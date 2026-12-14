/**
 * Pure selection helpers for the Home "Followed Tournaments"
 * card (Tournament Centre Phase 2, 2026-12-13). Kept React-
 * and Firestore-free so the picks are unit-testable.
 */

import type {
  LiveTournamentDocument,
  LiveTournamentFixture,
  LiveTournamentStanding,
} from './types';

/**
 * The next fixture to surface on the card: scheduled, has an
 * opponent (not a bye). Dated fixtures come first, soonest
 * first — but a dated fixture already in the past (result not
 * recorded yet) ranks after every future one, so the card
 * never advertises a stale "next match". Undated fixtures keep
 * round order after dated future ones.
 */
export function pickNextFixture(
  snapshot: LiveTournamentDocument,
  nowMs: number,
): LiveTournamentFixture | null {
  const scheduled = snapshot.fixtures.filter((f) => f.status === 'scheduled' && f.awayTeam);
  if (scheduled.length === 0) return null;
  // Compare parsed instants, not ISO strings: offsets make
  // string order wrong (2026-12-14 audit).
  const rank = (f: LiveTournamentFixture): [number, number, number] => {
    if (!f.scheduledAt) return [1, 0, f.round];
    const at = Date.parse(f.scheduledAt);
    if (Number.isNaN(at)) return [1, 0, f.round];
    return at >= nowMs ? [0, at, f.round] : [2, at, f.round];
  };
  return [...scheduled].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra[0] !== rb[0]) return ra[0] - rb[0];
    if (ra[1] !== rb[1]) return ra[1] - rb[1];
    return ra[2] - rb[2];
  })[0];
}

/** Most recent completed fixture (highest round), for the
 * no-upcoming-fixture card state. */
export function pickLatestResult(
  snapshot: LiveTournamentDocument,
): LiveTournamentFixture | null {
  const completed = snapshot.fixtures.filter((f) => f.status === 'completed');
  if (completed.length === 0) return null;
  return [...completed].sort((a, b) => b.round - a.round)[0];
}

/** Mini points table: the snapshot standings are already in
 * table order; the card shows the top four. */
export function miniTableRows(
  snapshot: LiveTournamentDocument,
  limit = 4,
): LiveTournamentStanding[] {
  return snapshot.standings.slice(0, Math.max(0, limit));
}
