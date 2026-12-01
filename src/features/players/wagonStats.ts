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
 * The repository is imported dynamically, following careerStats'
 * performance pattern (no storage/Firebase weight on import).
 */

import type { DomainEvent } from '@/domain/cricket/types';
import {
  aggregateWagonFromEvents,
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
  const events: DomainEvent[] = [];
  for (const app of player.appearances) {
    try {
      const matchEvents = await MatchRepository.getEventsForMatch(app.matchId);
      if (matchEvents) events.push(...matchEvents);
    } catch {
      // A single unreadable match must not sink the whole wheel.
      continue;
    }
  }
  if (events.length === 0) return null;
  return aggregateWagonFromEvents(events, names);
}
