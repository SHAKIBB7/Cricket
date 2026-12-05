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

import type { Tournament, TournamentFixture, TournamentFormat } from './types';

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

/**
 * Bug Hunt 6 BH6-11: THE format resolution for a tournament
 * record. An explicit format wins. A record whose format is
 * missing (legacy records written before the field existed —
 * or by a createTournament call that passed none) is resolved
 * from the fixtures it carries, because the two fixture systems
 * stamp disjoint stage vocabularies: league-system fixtures use
 * 'league' / 'qualifier1' / 'eliminator' / 'qualifier2', while
 * knockout fixtures use 'knockout'. A record with no such signal
 * (including no fixtures at all) resolves to KNOCKOUT — the
 * default every consumer assumed before Wave T, and the only
 * safe one: treating a league-shaped record as knockout prunes
 * its later rounds on the first recorded result, while the
 * reverse mistake merely leaves league fixtures unadvanced.
 */
/** The minimal shape format resolution needs: the format when
 * carried, plus the fixtures when available (callers holding
 * only a format — display gates, legacy records mid-load — are
 * valid inputs; without fixtures the knockout default applies). */
export interface FormatResolvable {
  format?: TournamentFormat;
  fixtures?: readonly TournamentFixture[];
}

export function resolveTournamentFormat(
  tournament: FormatResolvable
): TournamentFormat {
  if (tournament.format === 'league' || tournament.format === 'knockout') {
    return tournament.format;
  }
  const fixtures = tournament.fixtures ?? [];
  const leagueShaped = fixtures.some(
    (f) =>
      f.stage === 'league' ||
      f.stage === 'qualifier1' ||
      f.stage === 'eliminator' ||
      f.stage === 'qualifier2'
  );
  return leagueShaped ? 'league' : 'knockout';
}

/**
 * A copy of the record with `format` filled by
 * resolveTournamentFormat (the record itself when the format is
 * already explicit). Used at load/normalization boundaries so a
 * stored legacy record gains its format and the next save —
 * local or synced — always serializes a valid one.
 */
export function normalizeTournamentFormat<T extends FormatResolvable>(
  tournament: T
): T {
  const format = resolveTournamentFormat(tournament);
  return tournament.format === format ? tournament : { ...tournament, format };
}

/** The one format gate, tournament-shaped. Resolves a missing
 * format via resolveTournamentFormat (BH6-11). */
export function isLeagueTournament(tournament: FormatResolvable): boolean {
  return isLeagueFormat(resolveTournamentFormat(tournament));
}

/** The one format gate: is this tournament a pure knockout?
 * Resolves a missing format via resolveTournamentFormat. */
export function isKnockoutTournament(tournament: FormatResolvable): boolean {
  return !isLeagueTournament(tournament);
}
