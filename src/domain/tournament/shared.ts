/**
 * Pieces shared by the two tournament fixture systems — the
 * domain `TournamentEngine` (tournament.fixtures) and the feature
 * schedule (`src/features/tournaments/fixtures.ts`).
 *
 * WAVE T (2026-12-05 audit #20): the two systems used to each
 * decide "is this a league?" and each carry their own copy of the
 * circle-method BYE sentinel. The format gate and the sentinel
 * now live here exactly once, so the engine, the schedule module
 * and the tournament page can never disagree about which
 * knockout path a tournament uses:
 *
 * - league format  → IPL Playoffs (TournamentEngine fixtures)
 *   are the ONLY knockout path; the schedule carries league
 *   rounds (plus any legacy resulted bracket entries, read-only).
 * - knockout format → the schedule's top-4 bracket stays, and
 *   the engine advances its own knockout fixtures.
 */

import type { Tournament, TournamentFormat } from './types';

/**
 * Bye sentinel for the circle method: padded into the rotation
 * ring when the team count is odd. It is `null` wearing a string
 * cast so the ring stays a plain string array; a pairing drawn
 * against it is that round's bye. Both fixture generators import
 * this one instance — identity comparison (`===`) is the test.
 */
export const BYE_TEAM = null as unknown as string;

/** The one format gate: is this format the league format? */
export function isLeagueFormat(format: TournamentFormat): boolean {
  return format === 'league';
}

/** The one format gate: is this format the knockout format? */
export function isKnockoutFormat(format: TournamentFormat): boolean {
  return format === 'knockout';
}

/** The one format gate, tournament-shaped. */
export function isLeagueTournament(
  tournament: Pick<Tournament, 'format'>
): boolean {
  return isLeagueFormat(tournament.format);
}

/** The one format gate: is this tournament a pure knockout? */
export function isKnockoutTournament(
  tournament: Pick<Tournament, 'format'>
): boolean {
  return !isLeagueTournament(tournament);
}
