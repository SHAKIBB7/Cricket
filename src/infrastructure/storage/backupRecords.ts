import type {
  CricketGround,
  DomainEvent,
  DomainEventType,
  MatchScorecard,
} from '@/domain/cricket/types';
import type { Tournament } from '@/domain/tournament/types';
import type { SavedTeam } from '../database/dexie-db';

/**
 * Backup record schema guards (Wave Y1, audit #24).
 *
 * The backup/restore boundary is the one place untrusted data
 * enters the local database: backup files are plain JSON that
 * users share and hand-edit, and Drive payloads cross accounts
 * and app versions. Before this module, both restore paths
 * validated records with `any`-typed helpers that checked only
 * ids (D-11) — a record whose CORE FIELDS had the wrong types
 * (a match whose totalOvers is a string, an event whose type
 * is not a DomainEventType, a payload that is not an object)
 * was stored happily and surfaced later as broken rows, parked
 * sync ops, or engine replay crashes far from the import.
 *
 * The guards here are structural: required core fields must be
 * present with the right types, and OPTIONAL core fields are
 * type-checked whenever present (a field that exists with the
 * wrong type is corruption, not a legacy shape). Records from
 * real exports always satisfy them; the minimal records older
 * tests and legacy backups carry (id + names) satisfy them too
 * because everything beyond the core is optional.
 *
 * Sanitisation helpers (updatedAt clamping, sharing-field
 * stripping) live here too so the file import and the Drive
 * restore apply them identically.
 */

export const DOMAIN_EVENT_TYPES: readonly DomainEventType[] = [
  'MATCH_CREATED',
  'INNINGS_STARTED',
  'BALL_SCORED',
  'BOWLER_CHANGED',
  'STRIKE_SWAPPED',
  'BATTER_RETIRED',
  'BATTER_RESUMED',
  'PENALTY_AWARDED',
  'BALL_EDITED',
  'UNDO_LAST_ACTION',
  'INNINGS_COMPLETED',
  'MATCH_COMPLETED',
  'DLS_TARGET_APPLIED',
  'DLS_RESET',
  'PLAYER_RENAMED',
];

const DOMAIN_EVENT_TYPE_SET: ReadonlySet<string> = new Set(DOMAIN_EVENT_TYPES);

export function isDomainEventType(value: unknown): value is DomainEventType {
  return typeof value === 'string' && DOMAIN_EVENT_TYPE_SET.has(value);
}

export function isRecordLike(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function hasUsableId(record: Record<string, unknown>): boolean {
  return typeof record.id === 'string' && record.id.trim() !== '';
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Optional field passes when absent, or present with one of
 * the accepted shapes. `null` is accepted only when listed —
 * several scorecard fields are legitimately null in storage. */
function optionalFieldOk(
  record: Record<string, unknown>,
  field: string,
  ok: (value: unknown) => boolean,
): boolean {
  const value = record[field];
  return value === undefined || ok(value);
}

const isStringOrNull = (v: unknown): boolean => typeof v === 'string' || v === null;
const isObjectOrNull = (v: unknown): boolean => v === null || isRecordLike(v);

/**
 * A plausible scorecard: id + both team names as strings, and
 * every other core field correctly typed WHEN PRESENT
 * (totalOvers/currentInnings numeric, innings objects, squads
 * arrays, timestamps strings, isPublic boolean).
 */
export function isValidBackupMatch(value: unknown): value is MatchScorecard {
  if (!isRecordLike(value) || !hasUsableId(value)) return false;
  if (typeof value.teamA !== 'string' || typeof value.teamB !== 'string') return false;
  return (
    optionalFieldOk(value, 'totalOvers', isFiniteNumber) &&
    optionalFieldOk(value, 'currentInnings', isFiniteNumber) &&
    optionalFieldOk(value, 'targetScore', (v) => isFiniteNumber(v) || v === null) &&
    optionalFieldOk(value, 'status', (v) => typeof v === 'string') &&
    optionalFieldOk(value, 'tossWinner', isStringOrNull) &&
    optionalFieldOk(value, 'tossDecision', isStringOrNull) &&
    optionalFieldOk(value, 'firstInnings', isObjectOrNull) &&
    optionalFieldOk(value, 'secondInnings', isObjectOrNull) &&
    optionalFieldOk(value, 'teamASquad', Array.isArray) &&
    optionalFieldOk(value, 'teamBSquad', Array.isArray) &&
    optionalFieldOk(value, 'createdAt', (v) => typeof v === 'string') &&
    optionalFieldOk(value, 'updatedAt', (v) => typeof v === 'string') &&
    optionalFieldOk(value, 'isPublic', (v) => typeof v === 'boolean') &&
    optionalFieldOk(value, 'version', isFiniteNumber)
  );
}

/**
 * A plausible domain event: string ids, a type from the
 * DomainEventType union, and a payload that is a plain object
 * (the engine replays payloads — a string/array payload is a
 * crash waiting for the next rebuild). version/timestamp are
 * type-checked when present.
 */
export function isValidBackupEvent(value: unknown): value is DomainEvent {
  if (!isRecordLike(value)) return false;
  if (typeof value.eventId !== 'string' || value.eventId.trim() === '') return false;
  if (typeof value.matchId !== 'string' || value.matchId.trim() === '') return false;
  if (!isDomainEventType(value.type)) return false;
  if (!isRecordLike(value.payload)) return false;
  return (
    optionalFieldOk(value, 'version', isFiniteNumber) &&
    optionalFieldOk(value, 'timestamp', isFiniteNumber)
  );
}

export function isValidBackupTeam(value: unknown): value is SavedTeam {
  if (!isRecordLike(value) || !hasUsableId(value)) return false;
  if (typeof value.name !== 'string') return false;
  return (
    optionalFieldOk(value, 'captain', (v) => typeof v === 'string') &&
    optionalFieldOk(value, 'manager', (v) => typeof v === 'string') &&
    optionalFieldOk(value, 'players', Array.isArray) &&
    optionalFieldOk(value, 'createdAt', (v) => typeof v === 'string') &&
    optionalFieldOk(value, 'updatedAt', (v) => typeof v === 'string')
  );
}

export function isValidBackupTournament(value: unknown): value is Tournament {
  if (!isRecordLike(value) || !hasUsableId(value)) return false;
  if (typeof value.name !== 'string') return false;
  if (!Array.isArray(value.teams)) return false;
  if (!value.teams.every((team) => typeof team === 'string')) return false;
  return (
    optionalFieldOk(value, 'fixtures', Array.isArray) &&
    optionalFieldOk(value, 'format', (v) => typeof v === 'string') &&
    optionalFieldOk(value, 'createdAt', (v) => typeof v === 'string') &&
    optionalFieldOk(value, 'updatedAt', (v) => typeof v === 'string')
  );
}

export function isValidBackupGround(value: unknown): value is CricketGround {
  if (!isRecordLike(value) || !hasUsableId(value)) return false;
  if (typeof value.name !== 'string') return false;
  return (
    optionalFieldOk(value, 'latitude', (v) => isFiniteNumber(v) || v === null) &&
    optionalFieldOk(value, 'longitude', (v) => isFiniteNumber(v) || v === null) &&
    optionalFieldOk(value, 'createdAt', (v) => typeof v === 'string') &&
    optionalFieldOk(value, 'updatedAt', (v) => typeof v === 'string')
  );
}

/** The uid a record claims, across the camelCase and snake_case
 * spellings the two backends have used. */
export function recordUidOf(record: unknown): string | undefined {
  if (!isRecordLike(record)) return undefined;
  const uid = record.userId ?? record.user_id;
  return typeof uid === 'string' && uid !== '' ? uid : undefined;
}

/**
 * Clamp a record's timestamps to the import instant: a
 * future-dated updatedAt in a shared backup would otherwise
 * win every merge comparison against the recipient's newer
 * local records forever (recordTimestamp falls back to
 * createdAt, so a future createdAt is clamped too — no real
 * record was created in the future). Unparseable values are
 * left alone (they compare as epoch 0 in merges, i.e. they
 * lose, which is the safe direction).
 */
export function clampRecordTimestamps<T extends { updatedAt?: string; createdAt?: string }>(
  record: T,
  nowIso: string,
): T {
  const nowMs = Date.parse(nowIso);
  for (const field of ['updatedAt', 'createdAt'] as const) {
    const value = record[field];
    if (typeof value === 'string') {
      const ms = Date.parse(value);
      if (Number.isFinite(ms) && ms > nowMs) {
        record[field] = nowIso;
      }
    }
  }
  return record;
}

/**
 * Remove the multi-scorer sharing fields from an imported
 * match, unconditionally (Wave Y1, audit #24): cloud sharing
 * truth is the matches/{id}/sharing/state subdocument (Wave
 * R2), and a backup file must never be able to install a
 * scorer list or a scoring claim on the recipient's device —
 * local sharing is re-established only through
 * MatchSharingService.
 */
export function stripEmbeddedSharingFields<T extends object>(record: T): T {
  const mutable = record as Record<string, unknown>;
  delete mutable.scorerUids;
  delete mutable.activeScorerUid;
  delete mutable.activeScorerClaimedAt;
  return record;
}
