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
    // Bug Hunt 6 BH6-45: advancedSettings is a required core
    // field of the scorecard shape — a corrupt-typed value
    // (a string where the settings object belongs) imported
    // cleanly before and broke every settings read downstream.
    optionalFieldOk(value, 'advancedSettings', isRecordLike) &&
    // Bug Hunt 6 BH6-21: an EMBEDDED event log rides inside
    // the match record (the sync gather prefers it over the
    // standalone table), so it must pass the same event guard
    // as standalone events — before this, a match whose
    // embedded events carried an unknown type or a non-object
    // payload was stored verbatim and crashed the next replay.
    optionalFieldOk(value, 'events', (v) =>
      Array.isArray(v) &&
      v.every(
        (e) =>
          isValidBackupEvent(e) &&
          // B6: an embedded event must belong to THIS match.
          (e as { matchId?: unknown }).matchId === value.id,
      ),
    ) &&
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
 * crash waiting for the next rebuild). Bug Hunt 6 BH6-45:
 * version and timestamp are REQUIRED finite numbers, not
 * "when present" — every real DomainEvent carries both (the
 * engine stamps them at emit time), and a version-less event
 * corrupts the log's ordering while a timestamp-less one
 * breaks the replay's createdAt derivation.
 */
export function isValidBackupEvent(value: unknown): value is DomainEvent {
  if (!isRecordLike(value)) return false;
  if (typeof value.eventId !== 'string' || value.eventId.trim() === '') return false;
  if (typeof value.matchId !== 'string' || value.matchId.trim() === '') return false;
  if (!isDomainEventType(value.type)) return false;
  if (!isRecordLike(value.payload)) return false;
  return isFiniteNumber(value.version) && isFiniteNumber(value.timestamp);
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
    // Bug Hunt 6 BH6-45: matchOvers / leagueMeetings are core
    // tournament fields — a corrupt-typed value ('twenty')
    // imported cleanly before and poisoned schedule
    // generation. When present they must be finite numbers in
    // the same ranges the Firestore rules enforce (overs
    // 1–100, league meetings 1–10).
    optionalFieldOk(value, 'matchOvers', (v) => isFiniteNumber(v) && v >= 1 && v <= 100) &&
    optionalFieldOk(value, 'leagueMeetings', (v) => isFiniteNumber(v) && v >= 1 && v <= 10) &&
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
 * Clamp a record's mutable timestamps to the import instant:
 * a future-dated updatedAt in a shared backup would otherwise
 * win every merge comparison against the recipient's newer
 * local records forever, and a future-dated lastSyncedAt
 * would corrupt the sync bookkeeping the same way.
 *
 * Bug Hunt 6 BH6-56: createdAt is NEVER rewritten here. It is
 * rules-immutable on the cloud copy (an update whose createdAt
 * differs from the stored document's is denied), so "fixing" a
 * future createdAt at import permanently wedged the restored
 * record: it could never sync from that device again. The
 * record's createdAt wins verbatim — a rebuilt match derives
 * its createdAt from the record (fromScorecard), and the
 * event-log clamp below keeps a poisoned MATCH_CREATED
 * timestamp from future-dating a pure replay either.
 * Unparseable values are left alone (they compare as epoch 0
 * in merges, i.e. they lose, which is the safe direction).
 */
export function clampRecordTimestamps<
  T extends { updatedAt?: string; createdAt?: string; lastSyncedAt?: string },
>(
  record: T,
  nowIso: string,
): T {
  const nowMs = Date.parse(nowIso);
  for (const field of ['updatedAt', 'lastSyncedAt'] as const) {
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
 * Bug Hunt 6 BH6-22: clamp domain-event timestamps to the
 * import instant, on both restore paths. EventSourcedMatchEngine
 * .fromEvents derives the rebuilt match's createdAt from the
 * MATCH_CREATED event's timestamp, so one future-dated event
 * in a shared backup future-dated the whole rebuilt match (and
 * every stamp derived from it). Only the timestamp is touched —
 * versions, ids and payloads are the log's identity and stay
 * exactly as exported.
 */
export function clampEventTimestamps<T extends { timestamp?: unknown }>(
  events: readonly T[],
  nowMs: number,
): T[] {
  const out = events as T[];
  for (const event of out) {
    if (
      typeof event.timestamp === 'number' &&
      Number.isFinite(event.timestamp) &&
      event.timestamp > nowMs
    ) {
      event.timestamp = nowMs;
    }
  }
  return out;
}

/**
 * The backup size cap both restore paths enforce (Wave Y1 set
 * 25 MB for the file import; Bug Hunt 6 BH6-42 extends it to
 * the Drive download). A legitimate full-career export is a
 * few MB of JSON; anything past this is a corrupt file or an
 * abuse attempt, and parsing it costs real memory on a phone.
 */
export const MAX_BACKUP_BYTES = 25 * 1024 * 1024;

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

/**
 * Pull-path record validation (Offline-First Phase B2).
 *
 * The guards above were built for the backup/restore boundary,
 * but the cloud PULL path (SyncEngine.pullRemoteChanges) is an
 * intake of exactly the same kind: documents written by other
 * devices, older app versions, or a hand-edited console land in
 * Dexie and are trusted by every downstream reader. Before this
 * phase the pull relied on owner-scoped queries + stamp guards
 * alone, so a malformed cloud document was caught late — as a
 * broken row, a parked sync op, or an engine replay crash.
 *
 * validatePulledRecord applies the SAME structural guards as
 * the import path, plus two pull-specific checks:
 *  - oversize: a record whose serialized form exceeds
 *    MAX_PULLED_RECORD_BYTES cannot be one this app wrote
 *    (Firestore's own document limit is ~1 MiB; the app's
 *    largest observed full-match snapshot is ~10% of that), and
 *  - foreign uid: when the caller names the expected owner, a
 *    record that CLAIMS a different non-empty uid (either
 *    spelling, via recordUidOf) is rejected. A record claiming
 *    no uid at all passes — legacy documents predate the stamp.
 *
 * The verdict is data, never a throw: the pull SKIPS a rejected
 * record (quarantine) and leaves any local copy untouched, so
 * validation can never cause data loss — the worst case is a
 * corrupt cloud document not restoring until it is fixed.
 *
 * One deliberate layering note for matches: the scorecard's
 * EMBEDDED `events` field is not judged here. The pull resolves
 * the authoritative event list separately (event-chunk dual
 * read — the embedded list on the document may be a stale,
 * superseded copy that resolution discards), and the batch that
 * will actually be installed is validated in full by
 * validatePulledEvents. Judging the record by a list that is
 * about to be thrown away would quarantine good matches.
 */
export type PulledRecordKind = 'match' | 'team' | 'tournament' | 'ground';

export const MAX_PULLED_RECORD_BYTES = 1024 * 1024;

export type PulledRecordVerdict =
  | { ok: true }
  | { ok: false; reason: string };

const PULLED_RECORD_GUARDS: Record<PulledRecordKind, (value: unknown) => boolean> = {
  match: (value) => {
    if (!isRecordLike(value)) return false;
    const { events: _embeddedEvents, ...scorecardCore } = value;
    return isValidBackupMatch(scorecardCore);
  },
  team: isValidBackupTeam,
  tournament: isValidBackupTournament,
  ground: isValidBackupGround,
};

export function validatePulledRecord(
  kind: PulledRecordKind,
  value: unknown,
  expectedUid?: string,
): PulledRecordVerdict {
  try {
    if (!isRecordLike(value)) return { ok: false, reason: 'not-an-object' };
    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(value);
    } catch {
      return { ok: false, reason: 'unserializable' };
    }
    if (serialized !== undefined && serialized.length > MAX_PULLED_RECORD_BYTES) {
      return { ok: false, reason: 'oversized' };
    }
    if (!PULLED_RECORD_GUARDS[kind](value)) {
      return { ok: false, reason: 'schema' };
    }
    if (expectedUid) {
      const claimedUid = recordUidOf(value);
      if (claimedUid !== undefined && claimedUid !== expectedUid) {
        return { ok: false, reason: 'foreign-uid' };
      }
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: 'validator-error' };
  }
}

/**
 * The event-batch companion to validatePulledRecord: the list
 * a pull resolved for one match (chunk-assembled or embedded)
 * must consist entirely of plausible domain events before any
 * of it is installed — the batch is quarantined as a unit,
 * because installing a partial log (or deleting local events
 * as "stale" against a corrupt remote list) would lose scoring
 * history. Identity fields get the same leniency the install
 * path itself applies (an event may carry `id` instead of
 * `eventId`, and matchId is filled from the match being
 * pulled); every other requirement is the backup guard's,
 * verbatim (known DomainEventType, plain-object payload,
 * finite version + timestamp). An undefined list means the
 * pull resolved no events (e.g. an incomplete chunk set) and
 * is valid by definition — nothing will be installed.
 */
export function validatePulledEvents(
  events: unknown,
  matchId: string,
): PulledRecordVerdict {
  try {
    if (events === undefined) return { ok: true };
    if (!Array.isArray(events)) return { ok: false, reason: 'events-not-an-array' };
    for (const raw of events) {
      if (!isRecordLike(raw)) return { ok: false, reason: 'event-not-an-object' };
      // B6: a PRESENT matchId must name this match; only a
      // missing one gets the install path's fill-in leniency.
      if (
        raw.matchId !== undefined &&
        raw.matchId !== null &&
        raw.matchId !== '' &&
        raw.matchId !== matchId
      ) {
        return { ok: false, reason: 'event-match-mismatch' };
      }
      const candidate = {
        ...raw,
        eventId: raw.eventId || raw.id,
        matchId: raw.matchId || matchId,
      };
      if (!isValidBackupEvent(candidate)) {
        return { ok: false, reason: 'event-schema' };
      }
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: 'validator-error' };
  }
}
