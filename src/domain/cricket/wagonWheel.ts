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
import { cleanPlayerName, playerNameKey } from './formatters';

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
 * Zone centre angles, in degrees, for an SVG drawn with 0°
 * pointing UP (the bowler's end) and angles increasing CLOCKWISE
 * — the striker's viewpoint for a RIGHT-hander.
 *
 * INTERNATIONAL FIELD GEOMETRY (TAIMUR correction, 2026-12-08):
 * each centre sits on the zone's actual fielding position, not on
 * an equal-45° grid (the old grid put Point at 112.5°, well behind
 * square — TAIMUR flagged that Point belongs SQUARE of the wicket,
 * level with the striker):
 *
 *   Long Off 20° (just wide of straight) · Cover 60° (in front of
 *   square, off side) · Point 90° (square — level with the striker)
 *   · Third Man 135° (behind square, off side) · Fine Leg 225°
 *   (behind square, leg side) · Square Leg 270° (square — level
 *   with the striker) · Midwicket 312° (in front of square, leg
 *   side) · Long On 342° (just wide of straight, leg side).
 *
 * For a left-handed striker the field mirrors horizontally, so the
 * drawn angle is 360 − centre; the semantic zone is unchanged.
 */
const ZONE_CENTER_ANGLES: Readonly<Record<number, number>> = {
  3: 20, // Long Off
  2: 60, // Cover
  1: 90, // Point
  0: 135, // Third Man
  7: 225, // Fine Leg
  6: 270, // Square Leg
  5: 312, // Midwicket
  4: 342, // Long On
};

/** Clockwise-from-top order of the zones by centre angle (RHB). */
const CLOCKWISE_ZONES = [3, 2, 1, 0, 7, 6, 5, 4] as const;

export function shotZoneCenterAngle(zone: number, leftHanded: boolean): number {
  const center = ZONE_CENTER_ANGLES[zone] ?? 0;
  return leftHanded ? (360 - center) % 360 : center;
}

/**
 * The wedge arc a zone covers: the boundaries are the midpoints
 * between neighbouring zone centres, so the eight arcs tile the
 * full circle with no gaps (the behind-square arcs — Third Man
 * and Fine Leg — are honestly wider, as they are on a real field
 * map). `end` may exceed 360 for the wrap-around zone (Long On);
 * SVG polar math is periodic, and callers comparing arcs should
 * read them modulo 360.
 */
/**
 * Where a shot direction meets the boundary rope, drawn the way
 * the game is actually played (TAIMUR, 2026-12-08): directions are
 * measured FROM THE STRIKER, who stands at one END of the pitch —
 * not from the middle of the pitch. The ray starts at the striker
 * (cx, cy + originDy — originDy is the striker's offset below the
 * field centre, where the striker marker is drawn) and is
 * intersected with the field circle (centre cx/cy, radius r).
 * With originDy = 0 this reduces to the centre-based point.
 */
export function shotBoundaryPoint(
  cx: number,
  cy: number,
  r: number,
  angleDeg: number,
  originDy: number,
): { x: number; y: number } {
  const rad = (angleDeg * Math.PI) / 180;
  const dx = Math.sin(rad);
  const dy = -Math.cos(rad);
  // |O + t·d − C|² = r² with O − C = (0, originDy):
  // t² + 2·originDy·dy·t + (originDy² − r²) = 0 — take the far root.
  const b = 2 * originDy * dy;
  const c = originDy * originDy - r * r;
  const t = (-b + Math.sqrt(b * b - 4 * c)) / 2;
  return { x: cx + t * dx, y: cy + originDy + t * dy };
}

export function shotZoneArc(
  zone: number,
  leftHanded: boolean,
): { start: number; end: number } {
  const idx = CLOCKWISE_ZONES.indexOf(zone as (typeof CLOCKWISE_ZONES)[number]);
  if (idx < 0) return { start: 0, end: 45 };
  const centers = CLOCKWISE_ZONES.map((z) => ZONE_CENTER_ANGLES[z]);
  const center = centers[idx];
  const prev = idx === 0 ? centers[7] - 360 : centers[idx - 1];
  const next = idx === 7 ? centers[0] + 360 : centers[idx + 1];
  let start = (prev + center) / 2;
  let end = (center + next) / 2;
  if (leftHanded) {
    const mirroredStart = (((360 - end) % 360) + 360) % 360;
    let mirroredEnd = (((360 - start) % 360) + 360) % 360;
    if (mirroredEnd <= mirroredStart) mirroredEnd += 360;
    start = mirroredStart;
    end = mirroredEnd;
  }
  return { start, end };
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
  /** Phase 1 (Player ID): stable saved-team ids stamped by the
   * engine at emit time when known. Absent on legacy payloads —
   * aggregations key by `strikerPlayerId ?? name`. */
  strikerPlayerId?: string;
  dismissedPlayerId?: string;
  /** Who was dismissed on a wicket ball: false means the
   * NON-striker (e.g. a run out at the other end). scoreBall
   * stamps it inside every ball's ballInput; editHistoricalBall
   * also stamps it top-level. Absent on pre-stamp payloads, where
   * aggregateWagonByBatter falls back to name-only dismissal
   * handling. */
  isStrikerOut?: boolean;
  ballInput?: { isStrikerOut?: boolean };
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
 *
 * Phase 1 (Player ID): when `batterIds` is also given (the player's
 * stable saved-team id), a payload carrying a `strikerPlayerId`
 * stamp matches on the ID — a same-named teammate's stamped balls
 * never fold in, even though his name matches. Payloads without a
 * stamp (legacy logs) fall back to the name set, so callers that
 * pass names only see exactly the old behaviour.
 */
export function aggregateWagonFromEvents(
  events: readonly DomainEvent[],
  batterNames?: ReadonlySet<string>,
  batterIds?: ReadonlySet<string>,
): WagonAggregate | null {
  const wanted = batterNames
    ? new Set([...batterNames].map((n) => playerNameKey(n)))
    : null;
  const wantedIds = batterIds && batterIds.size > 0 ? batterIds : null;
  const agg = emptyWagonAggregate();
  for (const ev of events) {
    if (ev.type !== 'BALL_SCORED') continue;
    const p = (ev.payload ?? {}) as ZonedBallPayload;
    if (wantedIds && p.strikerPlayerId) {
      // Stamped ball: identity decides, the name set does not.
      if (!wantedIds.has(p.strikerPlayerId)) continue;
    } else if (wanted) {
      const striker = playerNameKey(p.striker ?? '');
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
 * (winner bats on 'Batting', fields on 'Bowling'); the other
 * innings of a two-innings match is then the other side — in
 * EITHER direction, so an attributed innings 2 also fixes innings
 * 1 when the toss record is unusable. Values in the returned map
 * are cleaned team keys (trimmed, lower-cased).
 *
 * Attribution is PER INNINGS (bug hunt 5 D5-4): the map carries
 * every innings that could be attributed and callers fold only
 * those, skipping the rest. The pre-fix rule — one unattributable
 * innings with balls voided the WHOLE match — silently wiped a
 * player's entire career wheel for that match over a single
 * corrupt or third innings. Returns null only when NO innings
 * can be attributed at all, so callers skip the match rather than
 * guess (bug hunt 4 D-MED-3: folding by striker name alone merges
 * a same-named opponent's shots into a player's career wheel).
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
  if (created && created.teamA && created.teamB && created.teamA !== created.teamB) {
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
    // D5-4 (audit W7b): derive in the other direction too — when
    // only innings 2 is named (INNINGS_STARTED) and the toss
    // record cannot speak for innings 1 (e.g. an empty
    // tossWinner), innings 1 is the other of the match's two
    // teams. Guarded to the two created teams: a third name in
    // the innings-2 slot is corrupt data, not a derivation base.
    if (!map.has(1) && map.has(2)) {
      const second = map.get(2);
      if (second === created.teamA) map.set(1, created.teamB);
      else if (second === created.teamB) map.set(1, created.teamA);
    }
  }
  // No innings attributable at all → the match cannot be scoped.
  if (map.size === 0) return null;
  return map;
}

/**
 * aggregateWagonFromEvents scoped to ONE team's innings of a
 * match (bug hunt 4 D-MED-3): only zoned balls from innings that
 * `teamName` batted are folded, so a same-named player on the
 * other side — whose shots live in the other innings — cannot
 * pollute the aggregate. Attribution is partial (bug hunt 5
 * D5-4): innings that cannot be attributed are skipped, not
 * folded and not fatal. Returns null when no innings can be
 * attributed at all, when none of the attributed innings belong
 * to `teamName`, or when the team has no zoned shot in its own
 * innings.
 */
export function aggregateWagonFromEventsForTeam(
  events: readonly DomainEvent[],
  batterNames: ReadonlySet<string>,
  teamName: string,
  batterIds?: ReadonlySet<string>,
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
  return aggregateWagonFromEvents(scoped, batterNames, batterIds);
}

/** Per-batter wagon aggregates for one innings' ball payloads (the
 * live snapshot's shape): one entry per batter with ≥1 zoned shot,
 * in first-appearance order. Returns null when nobody has one. */
export interface WagonBatterAggregate {
  name: string;
  /** Phase 1 (Player ID): stable saved-team id of the batter whose
   * spell this is, when the payloads carried the stamp. */
  playerId?: string;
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
  // payloads carry the dismissal: a batter who is out cannot bat
  // again in the innings, so when a name is dismissed its spell
  // closes and the name's next zoned ball opens a NEW entry
  // (duplicate display names, mirroring the scorecard's two lines
  // for the two players). A retired-hurt batter is the exception
  // — not out, may resume — so a hurt retirement never closes a
  // spell. One refinement (bug hunt 5 D5-7): a same-name
  // NON-striker run out does not close the striker's spell — the
  // payload's isStrikerOut flag says the striker was not the man
  // out. Two same-named batters at the crease TOGETHER, alternating
  // strike with no dismissal between their balls, were
  // indistinguishable from name-only payloads and shared an entry;
  // Phase 1 payload stamps (strikerPlayerId) separate exactly
  // that case, and unstamped payloads keep the name behaviour.
  // Phase 1 (Player ID): the spell-tracking keys are now
  // `strikerPlayerId ?? name` / `dismissedPlayerId ?? name` — the
  // spell-split logic itself is unchanged, so two same-named
  // batters carrying DIFFERENT stable ids hold separate entries
  // even at the crease together, while unstamped (legacy) payloads
  // key by name exactly as before.
  const entries: { name: string; playerId?: string; agg: WagonAggregate }[] = [];
  const currentByKey = new Map<string, WagonAggregate>();
  const dismissedKeys = new Set<string>();
  for (const p of payloads) {
    const name = (p.striker ?? '').trim();
    if (name && zonedBatRuns(p) !== null) {
      const spellKey = p.strikerPlayerId ?? name;
      let agg = currentByKey.get(spellKey);
      if (!agg || dismissedKeys.has(spellKey)) {
        agg = emptyWagonAggregate();
        const entry: { name: string; playerId?: string; agg: WagonAggregate } = { name, agg };
        if (p.strikerPlayerId) entry.playerId = p.strikerPlayerId;
        entries.push(entry);
        currentByKey.set(spellKey, agg);
        dismissedKeys.delete(spellKey);
      }
      addBallToWagon(agg, p);
    }
    if (p.isWicket) {
      const type = p.dismissalType ?? '';
      if (type !== 'Retired Hurt' && type !== 'Retire Hurt') {
        const dismissed = (p.dismissedBatter ?? p.striker ?? '').trim();
        if (dismissed) {
          // Bug hunt 5 D5-7: when the dismissed name equals the
          // striker's name, the payload's isStrikerOut tells the
          // two same-named men apart: false means the man out was
          // the NON-striker (run out at the other end) and the
          // striker — the spell this entry tracks — is still in,
          // so his spell must NOT close. (The dismissed partner's
          // earlier shots stay merged in the shared entry; two men
          // at the crease together remain inseparable from
          // name-only payloads — the documented limit above.) When
          // the flag is absent (pre-stamp payloads) the name-only
          // behaviour stands and the dismissal closes the name.
          // Phase 1: the guard is expressed on the spell KEYS —
          // the striker's spell is spared only when the key about
          // to close IS the striker's own key. With ids stamped, a
          // same-named non-striker's dismissal carries his own id,
          // so it closes his own spell and never the striker's.
          const strikerName = (p.striker ?? '').trim();
          const dismissedKey = p.dismissedPlayerId ?? dismissed;
          const strikerKey = p.strikerPlayerId ?? strikerName;
          const strikerWasOut = p.isStrikerOut ?? p.ballInput?.isStrikerOut;
          if (!(dismissedKey === strikerKey && strikerWasOut === false)) {
            dismissedKeys.add(dismissedKey);
          }
        }
      }
    }
  }
  if (entries.length === 0) return null;
  return entries.map((e) => {
    const out: WagonBatterAggregate = {
      name: e.name,
      runsByZone: e.agg.runsByZone,
      shotsByZone: e.agg.shotsByZone,
      shots: e.agg.totalShots,
    };
    if (e.playerId) out.playerId = e.playerId;
    return out;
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
