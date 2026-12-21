import Dexie, { Table } from 'dexie';
import { MatchScorecard, DomainEvent, CricketGround } from '@/domain/cricket/types';
import { Tournament } from '@/domain/tournament/types';
import { normalizeTeamPlayers, type TeamPlayer } from '@/domain/teams/playerIdentity';

export interface SavedTeam {
  id: string;
  userId?: string;
  name: string;
  captain: string;
  manager: string;
  /** F9-β2: stable player identities (was string[] before schema v4). */
  players: TeamPlayer[];
  createdAt: string;
  updatedAt?: string;
  /** 'CONFLICT' marks a preserved local-conflict branch copy
   * (P3-H3 pull protection), mirroring MatchScorecard. */
  syncStatus?: 'SYNCED' | 'PENDING' | 'LOCAL_ONLY' | 'CONFLICT';
}

export interface UserProfileRecord {
  id: string; // 'current' or user id
  uid?: string;
  name: string;
  email: string;
  photoUrl?: string;
  isLoggedIn: boolean;
  lastSyncedAt?: string;
  createdAt?: string;
  syncStatus?: 'SYNCED' | 'LOCAL_ONLY' | 'PENDING';
  /** Offline Phase 2: which fields carry an unsynced offline
   * edit ('name' | 'photo'). PENDING alone cannot distinguish
   * "photo cleared offline" from "photo never stored locally",
   * and guessing wrong either loses the edit or clears the
   * cloud photo. Absent on records written by older builds. */
  pendingFields?: string[];
}

export interface SyncQueueRecord {
  clientOpId: string;
  operationType:
    | 'UPSERT_MATCH'
    | 'UPSERT_MATCH_SHARING'
    | 'DELETE_MATCH'
    | 'UPSERT_TEAM'
    | 'DELETE_TEAM'
    | 'UPSERT_TOURNAMENT'
    | 'DELETE_TOURNAMENT'
    | 'UPSERT_GROUND'
    | 'DELETE_GROUND';
  entityId?: string;
  payload: any;
  status: 'PENDING' | 'SYNCED' | 'FAILED';
  retryCount: number;
  errorMessage?: string;
  createdAt: string;
  lastAttemptAt?: string;
  /**
   * PWA programme P7 (sync metadata S): provenance stamped at
   * enqueue time. Optional because ops queued by older builds
   * legitimately lack them. Since the audit fix P3-H1,
   * execution DOES depend on userId: an op stamped with a
   * non-null uid is only executed under that user's session
   * (held, never re-attributed, while another user is signed
   * in). schemaVersion/deviceId remain diagnostic.
   */
  schemaVersion?: number;
  userId?: string | null;
  deviceId?: string;
  /**
   * Wave Y1 (audit #7): ISO timestamps of the AUTOMATIC revivals
   * of a parked FAILED op (SyncEngine.autoReviveFailedOps). The
   * rolling-24h budget is computed from this list, so no schema
   * version bump is needed — the field is optional, unindexed,
   * and absent on every op queued by older builds (treated as
   * "never auto-revived"). Manual retryFailed() clears it.
   */
  autoReviveAts?: string[];
  /**
   * Permission-denied park (2026-12-15): machine-readable code of
   * the last execution failure (e.g. Firestore
   * 'permission-denied'), stamped beside errorMessage. Optional
   * and unindexed; absent on ops queued/parked by older builds
   * (the engine falls back to the error message text there).
   */
  errorCode?: string;
  /** Bug Hunt 8 S4: uid whose session parked this op with a
   * permission denial. A later DIFFERENT sign-in may be the
   * owning account, so auto-revive is allowed then; the same
   * uid would only deny again. */
  parkedUnderUid?: string;
}

export interface AppMetadataRecord {
  key: string;
  value: any;
  updatedAt: string;
}

/**
 * Wave Y2 (audit #10): per-match chunked-sync bookkeeping.
 * One row per match whose event log this device has pushed to
 * Firestore in chunked form: the checksums of the eventChunks
 * documents as last successfully uploaded by THIS device, keyed
 * by chunkId (v000000, v000100, …). SyncEngine recomputes every
 * chunk's checksum each push cycle and uploads only the chunks
 * whose checksum differs from the stored one. Device-local by
 * design — a device with no row simply uploads all chunks on
 * its first push. See infrastructure/sync/eventChunks.ts.
 */
export interface SyncMetaRecord {
  matchId: string;
  chunkChecksums: Record<string, string>;
  updatedAt: string;
}

export class CricScorerProDatabase extends Dexie {
  matches!: Table<MatchScorecard, string>;
  match_events!: Table<DomainEvent, string>;
  teams!: Table<SavedTeam, string>;
  tournaments!: Table<Tournament, string>;
  user_profile!: Table<UserProfileRecord, string>;
  sync_queue!: Table<SyncQueueRecord, string>;
  app_metadata!: Table<AppMetadataRecord, string>;
  grounds!: Table<CricketGround, string>;
  sync_meta!: Table<SyncMetaRecord, string>;

  constructor() {
    super('CricScorerPro_v2');

    // Schema Version 1 (Baseline)
    this.version(1).stores({
      matches: 'id, status, currentInnings, updatedAt, createdAt',
      match_events: 'eventId, matchId, version, timestamp, type',
      teams: 'id, name, createdAt',
      tournaments: 'id, name, format, createdAt',
      user_profile: 'id, email',
      sync_queue: 'clientOpId, operationType, status, createdAt',
    });

    // Schema Version 2 (Enterprise Offline-First & Conflict Versioning)
    this.version(2)
      .stores({
        matches: 'id, status, currentInnings, syncStatus, updatedAt, createdAt',
        match_events: 'eventId, matchId, version, timestamp, type, [matchId+version]',
        teams: 'id, name, syncStatus, createdAt',
        tournaments: 'id, name, format, syncStatus, createdAt',
        user_profile: 'id, email',
        sync_queue: 'clientOpId, operationType, status, createdAt, entityId, [status+createdAt]',
        app_metadata: 'key, updatedAt',
      })
      .upgrade((tx) => {
        return tx
          .table('matches')
          .toCollection()
          .modify((match: MatchScorecard) => {
            if (!match.syncStatus) {
              // D-8: v1 predates sync bookkeeping, so a missing
              // syncStatus means "never uploaded from this
              // device", NOT "synced". Default to 'PENDING' so
              // v1-era local-only matches read honestly. (Users
              // already past this upgrade keep the old stamp —
              // they can no longer be distinguished, accepted.)
              match.syncStatus = 'PENDING';
            }
          });
      });

    // Schema Version 3 (Cricket Grounds Map & Geo Venue Indexing)
    this.version(3).stores({
      matches: 'id, status, currentInnings, syncStatus, groundId, updatedAt, createdAt',
      match_events: 'eventId, matchId, version, timestamp, type, [matchId+version]',
      teams: 'id, name, syncStatus, createdAt',
      tournaments: 'id, name, format, syncStatus, createdAt',
      user_profile: 'id, email',
      sync_queue: 'clientOpId, operationType, status, createdAt, entityId, [status+createdAt]',
      app_metadata: 'key, updatedAt',
      grounds: 'id, name, googlePlaceId, createdAt, updatedAt',
    });

    // Schema Version 4 (F9-β2: stable player identities)
    // `players` is not an indexed field, so the stores map is unchanged;
    // the upgrade assigns every saved team's players durable ids once.
    // Idempotent: object-form players keep their ids (normalize passes
    // them through), so a re-run can never re-key a team.
    this.version(4)
      .stores({
        matches: 'id, status, currentInnings, syncStatus, groundId, updatedAt, createdAt',
        match_events: 'eventId, matchId, version, timestamp, type, [matchId+version]',
        teams: 'id, name, syncStatus, createdAt',
        tournaments: 'id, name, format, syncStatus, createdAt',
        user_profile: 'id, email',
        sync_queue: 'clientOpId, operationType, status, createdAt, entityId, [status+createdAt]',
        app_metadata: 'key, updatedAt',
        grounds: 'id, name, googlePlaceId, createdAt, updatedAt',
      })
      .upgrade((tx) => {
        return tx
          .table('teams')
          .toCollection()
          .modify((team: SavedTeam) => {
            team.players = normalizeTeamPlayers(team.players);
          });
      });

    // Schema Version 5 (Wave Y2: chunked event sync metadata)
    // Additive only: one new store holding per-match event-chunk
    // checksums (see SyncMetaRecord). No existing store changes
    // shape and no data migration is needed — a device with no
    // sync_meta rows behaves exactly as before and simply
    // uploads every chunk on its first Y2 push.
    this.version(5).stores({
      matches: 'id, status, currentInnings, syncStatus, groundId, updatedAt, createdAt',
      match_events: 'eventId, matchId, version, timestamp, type, [matchId+version]',
      teams: 'id, name, syncStatus, createdAt',
      tournaments: 'id, name, format, syncStatus, createdAt',
      user_profile: 'id, email',
      sync_queue: 'clientOpId, operationType, status, createdAt, entityId, [status+createdAt]',
      app_metadata: 'key, updatedAt',
      grounds: 'id, name, googlePlaceId, createdAt, updatedAt',
      sync_meta: 'matchId',
    });
  }
}

export const db = new CricScorerProDatabase();
