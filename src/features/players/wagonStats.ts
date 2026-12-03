/**
 * Career Wagon Wheel loading (Phase 4).
 *
 * Career stats aggregate from scorecards, but shot zones live in
 * the ball-event logs (Dexie `match_events`), so the wagon loads
 * separately: for every match the player appeared in, fetch its
 * events and fold the player's zoned shots (matched by recorded
 * name variants — BALL_SCORED payloads carry names, not ids) into
 * one aggregate. Returns null when the player has no zoned shot
 * anywhere, so the profile hides the section entirely.
 *
 * Bug hunt 4 D-MED-3: the fold is scoped to the innings the
 * player's OWN team batted in that match (the appearance's
 * teamFor). Folding by name across the whole match merged a
 * same-named opponent's shots — he bats in the OTHER innings —
 * into this player's wheel. Attribution is per innings (bug
 * hunt 5 D5-4): unattributable innings are skipped, and a match
 * contributes nothing only when none of the player's own team's
 * innings can be attributed (or the appearance carries no team).
 *
 * The repository is imported dynamically, following careerStats'
 * performance pattern (no storage/Firebase weight on import).
 */

import {
  aggregateWagonFromEventsForTeam,
  emptyWagonAggregate,
  mergeWagonAggregate,
  type WagonAggregate,
} from '@/domain/cricket/wagonWheel';
import type { CareerPlayer } from './careerStats';

export type CareerWagon = WagonAggregate;

export async function loadCareerWagon(
  player: CareerPlayer,
): Promise<WagonAggregate | null> {
  if (!player || player.appearances.length === 0) return null;
  const { MatchRepository } = await import(
    '@/infrastructure/storage/MatchRepository'
  );
  const names = new Set(player.nameVariants);
  let total: WagonAggregate | null = null;
  for (const app of player.appearances) {
    // Without the player's team for this match there is no way to
    // tell his innings from the opponent's — skip the match.
    if (!app.teamFor || !app.teamFor.trim()) continue;
    try {
      const matchEvents = await MatchRepository.getEventsForMatch(app.matchId);
      if (!matchEvents || matchEvents.length === 0) continue;
      const agg = aggregateWagonFromEventsForTeam(matchEvents, names, app.teamFor);
      if (!agg) continue;
      total = total
        ? mergeWagonAggregate(total, agg)
        : mergeWagonAggregate(emptyWagonAggregate(), agg);
    } catch {
      // A single unreadable match must not sink the whole wheel.
      continue;
    }
  }
  return total;
}
