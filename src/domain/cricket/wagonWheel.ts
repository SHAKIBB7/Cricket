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
  /** Wicket-ball stamps (the live builder's payload view carries
   * them too). Used only to tell two same-named batters apart in
   * aggregateWagonByBatter — a dismissed batter cannot bat again
   * in the innings, so the name's next spell is a different
   * player. */
  isWicket?: boolean;
  dismissedBatter?: string;
  dismissalType?: string;
}

/** The one eligibility rule for carrying a shot zone at all, shared
 * by the capture flow (which never arms the picker for these), the
 * engine's attach/edit paths and the aggregations: a wide, byes or
 * leg-byes have no shot direction — the runs did not come off a
 * shot. Legal balls and no-balls CAN carry a zone. */
export function canCarryShotZone(p: {
  isWide?: boolean;
  isByes?: boolean;
  isLegByes?: boolean;
}): boolean {
  return !p.isWide && !p.isByes && !p.isLegByes;
}

/** True when a ball payload carries a usable off-the-bat zone. */
export function zonedBatRuns(p: ZonedBallPayload): number | null {
  if (!isValidShotZone(p.shotZone)) return null;
  if (!canCarryShotZone(p)) return null;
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

/** Sum `from` into `into` (mutates and returns `into`) — for
 * combining per-match aggregates into a career total. */
export function mergeWagonAggregate(
  into: WagonAggregate,
  from: WagonAggregate,
): WagonAggregate {
  for (let z = 0; z < SHOT_ZONE_COUNT; z++) {
    into.runsByZone[z] += from.runsByZone[z];
    into.shotsByZone[z] += from.shotsByZone[z];
  }
  into.totalRuns += from.totalRuns;
  into.totalShots += from.totalShots;
  return into;
}

function cleanTeamKey(name: unknown): string {
  return typeof name === 'string' ? name.trim().toLowerCase() : '';
}

/**
 * Which team batted each innings of a match, derived from its
 * event log: an INNINGS_STARTED payload names its batting team
 * directly; innings 1 otherwise comes from the MATCH_CREATED toss
 * (winner bats on 'Batting', fields on 'Bowling'); innings 2 is
 * then the other side. Values in the returned map are cleaned
 * team keys (trimmed, lower-cased).
 *
 * Returns null when attribution is NOT reliable — no usable
 * MATCH_CREATED, or an innings that actually has balls cannot be
 * attributed — so callers skip the match rather than guess
 * (bug hunt 4 D-MED-3: folding by striker name alone merges a
 * same-named opponent's shots into a player's career wheel).
 */
export function inningsBattingTeams(
  events: readonly DomainEvent[],
): Map<number, string> | null {
  let created: {
    teamA: string;
    teamB: string;
    tossWinner: string;
    tossDecision: string;
  } | null = null;
  const map = new Map<number, string>();
  for (const ev of events) {
    const p = (ev.payload ?? {}) as Record<string, unknown>;
    if (ev.type === 'MATCH_CREATED') {
      created = {
        teamA: cleanTeamKey(p.teamA),
        teamB: cleanTeamKey(p.teamB),
        tossWinner: cleanTeamKey(p.tossWinner),
        tossDecision: typeof p.tossDecision === 'string' ? p.tossDecision : '',
      };
    } else if (ev.type === 'INNINGS_STARTED') {
      const n = typeof p.inningsNumber === 'number' ? p.inningsNumber : 0;
      const team = cleanTeamKey(p.battingTeam);
      if (n > 0 && team) map.set(n, team);
    }
  }
  if (!created || !created.teamA || !created.teamB || created.teamA === created.teamB) {
    return null;
  }
  if (!map.has(1)) {
    const winnerIsA = created.tossWinner === created.teamA;
    const winnerIsB = created.tossWinner === created.teamB;
    if ((winnerIsA || winnerIsB) && created.tossDecision === 'Batting') {
      map.set(1, created.tossWinner);
    } else if ((winnerIsA || winnerIsB) && created.tossDecision === 'Bowling') {
      map.set(1, winnerIsA ? created.teamB : created.teamA);
    }
  }
  if (!map.has(2) && map.has(1)) {
    map.set(2, map.get(1) === created.teamA ? created.teamB : created.teamA);
  }
  // Every innings that actually has balls must be attributed.
  for (const ev of events) {
    if (ev.type !== 'BALL_SCORED') continue;
    const p = (ev.payload ?? {}) as { inningsNumber?: unknown };
    const n = typeof p.inningsNumber === 'number' ? p.inningsNumber : 1;
    if (!map.has(n)) return null;
  }
  return map;
}

/**
 * aggregateWagonFromEvents scoped to ONE team's innings of a
 * match (bug hunt 4 D-MED-3): only zoned balls from innings that
 * `teamName` batted are folded, so a same-named player on the
 * other side — whose shots live in the other innings — cannot
 * pollute the aggregate. Returns null when the match's innings
 * cannot be reliably attributed to teams, or when the team has
 * no zoned shot in its own innings.
 */
export function aggregateWagonFromEventsForTeam(
  events: readonly DomainEvent[],
  batterNames: ReadonlySet<string>,
  teamName: string,
): WagonAggregate | null {
  const teamKey = cleanTeamKey(teamName);
  if (!teamKey) return null;
  const batting = inningsBattingTeams(events);
  if (!batting) return null;
  const ownInnings = new Set<number>();
  for (const [n, team] of batting) {
    if (team === teamKey) ownInnings.add(n);
  }
  if (ownInnings.size === 0) return null;
  // Keep only the BALL_SCORED events of the team's own innings
  // (an event without an innings stamp belongs to the innings in
  // progress, tracked from INNINGS_STARTED), then fold with the
  // shared name attribution.
  const scoped: DomainEvent[] = [];
  let currentInnings = 1;
  for (const ev of events) {
    if (ev.type === 'INNINGS_STARTED') {
      const n = (ev.payload as { inningsNumber?: unknown } | undefined)?.inningsNumber;
      if (typeof n === 'number' && n > 0) currentInnings = n;
      continue;
    }
    if (ev.type !== 'BALL_SCORED') continue;
    const p = (ev.payload ?? {}) as { inningsNumber?: unknown };
    const n = typeof p.inningsNumber === 'number' ? p.inningsNumber : currentInnings;
    if (ownInnings.has(n)) scoped.push(ev);
  }
  return aggregateWagonFromEvents(scoped, batterNames);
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
  // Bug hunt 4 B-LOW-5: keying by name alone merged two DISTINCT
  // same-named batters of one innings into a single entry. The
  // payloads carry no player id, but they do carry the dismissal:
  // a batter who is out cannot bat again in the innings, so when
  // a name is dismissed its spell closes and the name's next zoned
  // ball opens a NEW entry (duplicate display names, mirroring
  // the scorecard's two lines for the two players). A retired-hurt
  // batter is the exception — not out, may resume — so a hurt
  // retirement never closes a spell. Two same-named batters at the
  // crease TOGETHER, alternating strike with no dismissal between
  // their balls, remain indistinguishable from name-only payloads
  // and still share an entry; separating those needs player ids
  // in the payload, which the live view does not carry.
  const entries: { name: string; agg: WagonAggregate }[] = [];
  const currentByName = new Map<string, WagonAggregate>();
  const dismissedNames = new Set<string>();
  for (const p of payloads) {
    const name = (p.striker ?? '').trim();
    if (name && zonedBatRuns(p) !== null) {
      let agg = currentByName.get(name);
      if (!agg || dismissedNames.has(name)) {
        agg = emptyWagonAggregate();
        entries.push({ name, agg });
        currentByName.set(name, agg);
        dismissedNames.delete(name);
      }
      addBallToWagon(agg, p);
    }
    if (p.isWicket) {
      const type = p.dismissalType ?? '';
      if (type !== 'Retired Hurt' && type !== 'Retire Hurt') {
        const dismissed = (p.dismissedBatter ?? p.striker ?? '').trim();
        if (dismissed) dismissedNames.add(dismissed);
      }
    }
  }
  if (entries.length === 0) return null;
  return entries.map((e) => ({
    name: e.name,
    runsByZone: e.agg.runsByZone,
    shotsByZone: e.agg.shotsByZone,
    shots: e.agg.totalShots,
  }));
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
