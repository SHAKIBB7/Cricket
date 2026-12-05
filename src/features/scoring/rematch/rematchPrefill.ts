/**
 * Rematch prefill handoff (Wave U1, audit #14).
 *
 * A rematch starts a NEW match with the same two teams (and
 * their squads), overs/format, venue/ground and playing
 * conditions as a finished (or any) earlier match. Toss and the
 * playing XI stay fresh — they are per-match decisions, made on
 * the New Match / opening-players flow as usual.
 *
 * Transport: the source surface (summary, match center, history)
 * stashes a typed RematchPrefill in sessionStorage and routes to
 * `/matches/new?prefill=rematch`; the New Match page consumes it
 * ONCE (one-shot — a later plain visit to /matches/new never
 * re-applies a stale rematch) inside its mount effect, following
 * the page's existing groundId query-param pattern. The normal
 * flow is untouched when the flag/key are absent.
 *
 * Tournament linkage is deliberately NOT carried: a rematch of a
 * tournament match is a FREE match. buildRematchPrefill never
 * copies tournamentId/fixtureId, and consumeRematchPrefill
 * rejects payloads that smuggle them in at the top level.
 */
import type { MatchScorecard } from '@/domain/cricket/types';
import type { TeamPlayer } from '@/domain/teams/playerIdentity';
import type { BowlingLimitMode } from '@/domain/cricket/bowling-limiter/BowlingLimiter';

export const REMATCH_PREFILL_KEY = 'csp_rematch_prefill';
export const REMATCH_NEW_MATCH_PATH = '/matches/new?prefill=rematch';

export interface RematchPrefill {
  teamA: string;
  teamB: string;
  teamASquad: TeamPlayer[];
  teamBSquad: TeamPlayer[];
  overs: number;
  venue?: string;
  groundId?: string;
  players: number;
  wideBall: boolean;
  wideReball: boolean;
  wideRun: number;
  noBall: boolean;
  noBallReball: boolean;
  noBallRun: number;
  bowlingLimitMode: BowlingLimitMode;
  customOverLimit: number;
  /** True when the source match belonged to a tournament — the
   *  rematch is still a free match; surfaces use this only to
   *  word the note/tooltip honestly. */
  sourceWasTournament: boolean;
}

function squadOf(
  primary: TeamPlayer[] | undefined,
  fallback: TeamPlayer[] | undefined,
): TeamPlayer[] {
  if (Array.isArray(primary) && primary.length > 0) return primary;
  if (Array.isArray(fallback)) return fallback;
  return [];
}

/**
 * Build the prefill from a full scorecard. Squads come from the
 * record's own squad fields first, then the advancedSettings
 * copies the setup flow stamped. Tournament ids are read ONLY
 * to set sourceWasTournament — never copied into the prefill.
 */
export function buildRematchPrefill(match: MatchScorecard): RematchPrefill {
  const adv = match.advancedSettings;
  return {
    teamA: match.teamA,
    teamB: match.teamB,
    teamASquad: squadOf(match.teamASquad, adv?.teamASquad),
    teamBSquad: squadOf(match.teamBSquad, adv?.teamBSquad),
    overs: match.totalOvers || adv?.originalTotalOvers || 6,
    venue: match.venue || adv?.venue || undefined,
    groundId: match.groundId || adv?.groundId || undefined,
    players: adv?.players ?? 11,
    wideBall: adv?.wideBall ?? true,
    wideReball: adv?.wideReball ?? true,
    wideRun: adv?.wideRun ?? 1,
    noBall: adv?.noBall ?? true,
    noBallReball: adv?.noBallReball ?? true,
    noBallRun: adv?.noBallRun ?? 1,
    bowlingLimitMode: adv?.bowlingLimitMode ?? 'international',
    customOverLimit: adv?.isManualLimitEnabled
      ? adv.manualOverLimit
      : adv?.maxOversPerBowler ?? 4,
    sourceWasTournament: Boolean(adv?.tournamentId),
  };
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Storage can throw in hardened WebViews — the handoff is
    // best-effort; the New Match page then opens blank as before.
  }
  return null;
}

/** Stash the prefill for the New Match page. Returns false when
 *  storage is unavailable (caller should still navigate — the
 *  page simply opens unfilled). */
export function stashRematchPrefill(
  prefill: RematchPrefill,
  storage: StorageLike | null = defaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(REMATCH_PREFILL_KEY, JSON.stringify(prefill));
    return true;
  } catch {
    return false;
  }
}

function isValidPrefill(value: unknown): value is RematchPrefill {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  // A prefill must never carry tournament linkage — reject the
  // whole payload rather than silently honouring a smuggled id.
  if ('tournamentId' in v || 'fixtureId' in v) return false;
  return (
    typeof v.teamA === 'string' &&
    v.teamA.trim().length > 0 &&
    typeof v.teamB === 'string' &&
    v.teamB.trim().length > 0 &&
    typeof v.overs === 'number' &&
    Number.isFinite(v.overs) &&
    v.overs > 0 &&
    Array.isArray(v.teamASquad) &&
    Array.isArray(v.teamBSquad)
  );
}

/**
 * One-shot consume: reads AND removes the stashed prefill, so a
 * rematch applies exactly once. Returns null when absent,
 * malformed, or storage is unavailable.
 */
export function consumeRematchPrefill(
  storage: StorageLike | null = defaultStorage(),
): RematchPrefill | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(REMATCH_PREFILL_KEY);
    storage.removeItem(REMATCH_PREFILL_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isValidPrefill(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
