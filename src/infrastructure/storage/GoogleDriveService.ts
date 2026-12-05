import { db, type SavedTeam } from '../database/dexie-db';
import { GoogleDriveAuthSpec } from '../auth/google-drive-auth-spec';
import { normalizeTeamPlayers } from '@/domain/teams/playerIdentity';
import type {
  CricketGround,
  DomainEvent,
  MatchScorecard,
} from '@/domain/cricket/types';
import type { Tournament } from '@/domain/tournament/types';
import { isEmbeddedWebView } from '@/lib/platform';
import {
  clampEventTimestamps,
  clampRecordTimestamps,
  isRecordLike,
  isValidBackupEvent,
  isValidBackupGround,
  isValidBackupTeam,
  isValidBackupTournament,
  MAX_BACKUP_BYTES,
  recordUidOf,
  stripEmbeddedSharingFields,
} from './backupRecords';

export interface DriveBackupFile {
  id: string;
  name: string;
  createdTime: string;
  modifiedTime?: string;
  size?: string;
}

export interface DriveRestoreSummary {
  matchesCount: number;
  teamsCount: number;
  tournamentsCount: number;
  matchEventsCount: number;
  groundsCount?: number;
  /**
   * P3-M2: per-record merge accounting (merge mode only counts
   * what the timestamp comparison decided; replace mode reports
   * every restored record as added). Mirrors the `detail` shape
   * StorageManagerService.importDatabase returns.
   */
  detail?: { added: number; updated: number; skipped: number };
  /**
   * Bug Hunt 6 BH6-23: records validation dropped during this
   * restore (guard failures + conflict branches, each counted
   * once — the same accounting the file import reports). The
   * Drive path used to drop them silently; the restore dialog
   * now surfaces the count like the file dialog does.
   */
  dropped: number;
}

export interface BackupPayload {
  app: string;
  version: string;
  schemaVersion: number;
  exportedAt: string;
  userUid: string | null;
  stats: {
    matchesCount: number;
    teamsCount: number;
    tournamentsCount: number;
    matchEventsCount: number;
    groundsCount?: number;
  };
  // Wave Y1 (audit #24 / audit A#2): the payload arrays carry
  // the real record types — they were `any[]`, so restored data
  // flowed into Dexie with no type barrier at all. Restore
  // narrows unknown input through the backupRecords guards
  // before anything is written.
  matches: MatchScorecard[];
  matchEvents: DomainEvent[];
  teams: SavedTeam[];
  tournaments: Tournament[];
  grounds?: CricketGround[];
}

/** The unvalidated shape of a downloaded Drive backup before
 * restoreToIndexedDb narrows it (Wave Y1). */
interface RawDriveBackup {
  app?: unknown;
  version?: unknown;
  schemaVersion?: unknown;
  exportedAt?: unknown;
  userUid?: unknown;
  matches?: unknown;
  matchEvents?: unknown;
  teams?: unknown;
  tournaments?: unknown;
  grounds?: unknown;
}

/** Drive backups from older app versions can carry partial
 * match/event records (pre-DomainEvent-union event shapes,
 * matches with only an id + teamA). The Drive restore's
 * long-standing contract accepts them — the Dexie tables'
 * record types are the storage contract — so these two guards
 * check identity only. The FILE import (the sharing vector) is
 * the strict path; see StorageManagerService.parseBackup. */
function isDriveMatchRecord(value: unknown): value is MatchScorecard {
  return isRecordLike(value) && typeof value.id === 'string' && value.id.trim() !== '';
}

function isDriveEventRecord(value: unknown): value is DomainEvent {
  // Bug Hunt 6 BH6-43: identities must be non-empty after trim,
  // matching the sibling match guard above — an empty-string
  // eventId/matchId passed before and produced unaddressable
  // rows in the event table.
  return (
    isRecordLike(value) &&
    typeof value.eventId === 'string' &&
    value.eventId.trim() !== '' &&
    typeof value.matchId === 'string' &&
    value.matchId.trim() !== ''
  );
}

/**
 * Bug Hunt 6 BH6-21: a Drive match's EMBEDDED event log must
 * pass the same strict event guard as the file import's
 * standalone events (known type, object payload, version +
 * timestamp). The Drive match guard itself stays identity-only
 * for the record's own fields (the legacy contract above), but
 * an embedded log is replayed verbatim by the engine — an
 * unknown type or a non-object payload stored inside a match
 * crashed the next rebuild exactly as on the file path.
 */
function hasValidEmbeddedEvents(value: unknown): boolean {
  if (!isRecordLike(value)) return false;
  const events = value.events;
  if (events === undefined) return true;
  return Array.isArray(events) && events.every((e) => isValidBackupEvent(e));
}

declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (response: any) => void;
            error_callback?: (error: any) => void;
            prompt?: string;
          }) => {
            requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
          };
        };
      };
    };
  }
}

export class GoogleDriveService {
  /**
   * Least-privilege scope: only access files created or opened by this app.
   */
  static readonly DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

  /**
   * Maximum ephemeral in-memory retention window (5 minutes).
   * Prevents long-lived token retention in client memory.
   */
  static readonly MAX_EPHEMERAL_TTL_MS = 5 * 60 * 1000;

  // In-memory token cache (strictly never persisted to localStorage or IndexedDB)
  private static cachedAccessToken: string | null = null;
  private static tokenExpiresAt: number = 0;

  /**
   * Clears the in-memory access token cache immediately.
   */
  static clearCachedToken(): void {
    this.cachedAccessToken = null;
    this.tokenExpiresAt = 0;
  }

  /**
   * Retrieves the currently active cached ephemeral access token if valid and unexpired.
   */
  static getCachedAccessToken(): string | null {
    if (this.cachedAccessToken && Date.now() < this.tokenExpiresAt - 15000) {
      return this.cachedAccessToken;
    }
    return null;
  }

  /**
   * Test/internal helper to inject an ephemeral token with TTL capping.
   */
  static setCachedTokenForTesting(token: string | null, expiresInSec = 3600): void {
    if (!token) {
      this.clearCachedToken();
      return;
    }
    const effectiveTtlMs = Math.min(expiresInSec * 1000, this.MAX_EPHEMERAL_TTL_MS);
    this.cachedAccessToken = token;
    this.tokenExpiresAt = Date.now() + effectiveTtlMs;
  }

  /**
   * Revokes the active Google Drive access token with Google OAuth2 revocation endpoint
   * and immediately purges in-memory token state.
   */
  static async revokeAccessToken(tokenToRevoke?: string): Promise<boolean> {
    const targetToken = tokenToRevoke || this.cachedAccessToken;
    this.clearCachedToken();
    if (!targetToken) return true;

    try {
      await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(targetToken)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Diagnostic check for whether Google Drive OAuth Client ID is configured.
   */
  static isDriveConfigured(): boolean {
    const rawClientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
    return Boolean(
      rawClientId &&
      rawClientId.trim() !== '' &&
      !rawClientId.includes('xxxxxxxx') &&
      !rawClientId.startsWith('your-') &&
      rawClientId !== '[SENSITIVE]' &&
      rawClientId.endsWith('.apps.googleusercontent.com')
    );
  }

  /**
   * Dynamically loads Google Identity Services client script if not already on page.
   */
  static async loadGisScript(): Promise<void> {
    if (typeof window === 'undefined') return;
    if (window.google?.accounts?.oauth2) return;

    return new Promise((resolve, reject) => {
      const existingScript = document.getElementById('google-gsi-client');
      if (existingScript) {
        existingScript.addEventListener('load', () => resolve());
        existingScript.addEventListener('error', (e) => reject(new Error('Failed to load Google Identity Services.')));
        return;
      }

      const script = document.createElement('script');
      script.id = 'google-gsi-client';
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('Failed to load Google Identity Services SDK.'));
      document.body.appendChild(script);
    });
  }

  /**
   * Retrieves an ephemeral access token for Google Drive API using incremental authorization.
   */
  static async requestAccessToken(customClientId?: string): Promise<string> {
    // Return cached token if valid and within ephemeral retention window
    if (this.cachedAccessToken && Date.now() < this.tokenExpiresAt - 15000) {
      return this.cachedAccessToken;
    }

    // Ephemeral token expired or close to expiry: cleanly purge
    this.clearCachedToken();

    if (typeof window === 'undefined') {
      throw new Error('Google Drive authorization requires a browser environment.');
    }

    // Bug hunt P-1: the GIS token flow is popup-based and Google
    // blocks OAuth inside embedded WebViews — fail loudly with a
    // clear reason instead of opening a popup that can never
    // complete. (A native wrapper needs a native auth plugin;
    // there is no web-side redirect equivalent for GIS tokens.)
    if (isEmbeddedWebView()) {
      throw new Error(
        'Google Drive backup is unavailable inside the app shell because Google blocks sign-in popups there. Open Cric Scorer Pro in your browser to use Drive backup.'
      );
    }

    await this.loadGisScript();

    const rawClientId = customClientId || process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
    const isUnconfiguredClientId =
      !rawClientId ||
      rawClientId.trim() === '' ||
      rawClientId.includes('xxxxxxxx') ||
      rawClientId.startsWith('your-') ||
      rawClientId === '[SENSITIVE]';

    if (isUnconfiguredClientId) {
      throw new Error(
        'Google OAuth Client ID is not configured. Please set NEXT_PUBLIC_GOOGLE_CLIENT_ID in your environment variables (e.g. Vercel Project Settings or .env.local).'
      );
    }

    const clientId = rawClientId;

    return new Promise((resolve, reject) => {
      try {
        const tokenClient = window.google!.accounts.oauth2.initTokenClient({
          client_id: clientId,
          scope: this.DRIVE_FILE_SCOPE,
          callback: (response: any) => {
            if (response.error) {
              reject(new Error(`Drive authorization error: ${response.error_description || response.error}`));
              return;
            }
            if (!response.access_token) {
              reject(new Error('No access token received from Google Identity Services.'));
              return;
            }

            const receivedExpiresInSec = Number(response.expires_in) || 3599;
            // Cap in-memory retention strictly to MAX_EPHEMERAL_TTL_MS (5 min)
            const effectiveTtlMs = Math.min(receivedExpiresInSec * 1000, this.MAX_EPHEMERAL_TTL_MS);
            this.cachedAccessToken = response.access_token;
            this.tokenExpiresAt = Date.now() + effectiveTtlMs;
            resolve(response.access_token);
          },
          error_callback: (err: any) => {
            reject(new Error(err?.message || 'Authorization popup closed or request cancelled.'));
          },
        });

        tokenClient.requestAccessToken({ prompt: '' });
      } catch (err: any) {
        reject(new Error(`Failed to initialize Google token client: ${err.message || err}`));
      }
    });
  }

  /**
   * Creates full backup JSON payload from IndexedDB tables without interrupting local operations.
   * If userUid is provided, ensures only data belonging to or created by that user is included.
   */
  static async createBackupPayload(userUid?: string): Promise<BackupPayload> {
    const [matches, matchEvents, teams, tournaments, grounds] = await Promise.all([
      db.matches.toArray(),
      db.match_events.toArray(),
      db.teams.toArray(),
      db.tournaments.toArray(),
      db.grounds.toArray(),
    ]);

    // Apply strict user isolation if userUid is provided:
    // a record with no owner stamp is unclaimed (included);
    // a record stamped with another uid is excluded.
    const ownedByCaller = (record: { userId?: string }): boolean => {
      if (!userUid) return true;
      const owner = recordUidOf(record);
      return !owner || owner === userUid;
    };
    const filteredMatches = matches.filter(ownedByCaller);
    const filteredTeams = teams.filter(ownedByCaller);
    const filteredTournaments = tournaments.filter(ownedByCaller);
    const filteredGrounds = grounds.filter(ownedByCaller);

    // Only include match events belonging to the included matches
    const allowedMatchIds = new Set(filteredMatches.map((m) => m.id));
    const filteredMatchEvents = matchEvents.filter((e) => allowedMatchIds.has(e.matchId));

    return {
      app: 'Cric Scorer Pro',
      version: '2.5.0',
      schemaVersion: 3,
      exportedAt: new Date().toISOString(),
      userUid: userUid || null,
      stats: {
        matchesCount: filteredMatches.length,
        teamsCount: filteredTeams.length,
        tournamentsCount: filteredTournaments.length,
        matchEventsCount: filteredMatchEvents.length,
        groundsCount: filteredGrounds.length,
      },
      matches: filteredMatches,
      matchEvents: filteredMatchEvents,
      teams: filteredTeams,
      tournaments: filteredTournaments,
      grounds: filteredGrounds,
    };
  }

  /**
   * Uploads backup JSON payload to Google Drive using multipart upload.
   */
  static async uploadBackup(
    accessToken: string,
    backupData: BackupPayload
  ): Promise<{ id: string; name: string }> {
    GoogleDriveAuthSpec.assertTokenSeparation(accessToken);
    const dateStr = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const fileName = `cric-scorer-pro-backup-${dateStr}.json`;

    const metadata = {
      name: fileName,
      mimeType: 'application/json',
      description: 'Cric Scorer Pro Cricket Match & Tournament Backup',
      appProperties: {
        app: 'cric-scorer-pro',
        version: backupData.version || '2.5.0',
        exportedAt: backupData.exportedAt,
      },
    };

    const boundary = '-------cric_scorer_pro_multipart_boundary_314159';
    const delimiter = `\r\n--${boundary}\r\n`;
    const closeDelimiter = `\r\n--${boundary}--`;

    const multipartRequestBody =
      delimiter +
      'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
      JSON.stringify(metadata) +
      delimiter +
      'Content-Type: application/json\r\n\r\n' +
      JSON.stringify(backupData, null, 2) +
      closeDelimiter;

    const response = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body: multipartRequestBody,
      }
    );

    if (!response.ok) {
      if (response.status === 401) {
        this.clearCachedToken();
      }
      const errText = await response.text();
      throw new Error(`Google Drive upload failed (${response.status}): ${errText}`);
    }

    const result = await response.json();
    return {
      id: result.id,
      name: result.name || fileName,
    };
  }

  /**
   * Queries Google Drive for backups previously created by Cric Scorer Pro.
   */
  static async listBackups(accessToken: string): Promise<DriveBackupFile[]> {
    GoogleDriveAuthSpec.assertTokenSeparation(accessToken);
    const query = encodeURIComponent("name contains 'cric-scorer-pro-backup' and trashed = false");
    const fields = encodeURIComponent('files(id, name, createdTime, modifiedTime, size)');
    const url = `https://www.googleapis.com/drive/v3/files?q=${query}&fields=${fields}&orderBy=createdTime%20desc&pageSize=30`;

    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!response.ok) {
      if (response.status === 401) {
        this.clearCachedToken();
      }
      const errText = await response.text();
      throw new Error(`Failed to list backups from Google Drive (${response.status}): ${errText}`);
    }

    const data = await response.json();
    return data.files || [];
  }

  /**
   * Downloads backup file content from Google Drive by fileId.
   *
   * Bug Hunt 6 BH6-42: the file import's 25 MB cap applies
   * here too. When the caller knows the file's size (the
   * Drive file listing carries it), an oversized backup is
   * rejected BEFORE the download starts; the downloaded body
   * is then measured again before parsing, so a listing that
   * understated the size (or none was known) cannot smuggle a
   * giant payload into JSON.parse on a phone.
   */
  static async downloadBackup(
    accessToken: string,
    fileId: string,
    knownSizeBytes?: number,
  ): Promise<BackupPayload> {
    GoogleDriveAuthSpec.assertTokenSeparation(accessToken);
    if (knownSizeBytes !== undefined && knownSizeBytes > MAX_BACKUP_BYTES) {
      throw new Error(
        `Backup file is too large (${Math.round(knownSizeBytes / (1024 * 1024))} MB). Backups over 25 MB cannot be restored.`,
      );
    }
    const url = `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`;

    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!response.ok) {
      if (response.status === 401) {
        this.clearCachedToken();
      }
      const errText = await response.text();
      throw new Error(`Failed to download backup file (${response.status}): ${errText}`);
    }

    const text = await response.text();
    const byteLength =
      typeof TextEncoder !== 'undefined'
        ? new TextEncoder().encode(text).length
        : text.length;
    if (byteLength > MAX_BACKUP_BYTES) {
      throw new Error(
        `Backup file is too large (${Math.round(byteLength / (1024 * 1024))} MB). Backups over 25 MB cannot be restored.`,
      );
    }
    return JSON.parse(text) as BackupPayload;
  }

  /**
   * Permanently deletes a specific backup snapshot file from Google Drive by fileId.
   * Under drive.file scope, this cleanly removes the file without affecting any local
   * match data or any other cloud backups.
   */
  static async deleteBackup(accessToken: string, fileId: string): Promise<void> {
    GoogleDriveAuthSpec.assertTokenSeparation(accessToken);
    if (!fileId) {
      throw new Error('File ID is required to delete a backup.');
    }

    const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`;

    const response = await fetch(url, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (response.status === 401) {
      this.clearCachedToken();
      throw new Error('Google Drive authorization expired (401). Please try again.');
    }

    if (!response.ok && response.status !== 204 && response.status !== 404) {
      const errText = await response.text();
      throw new Error(`Failed to delete backup from Google Drive (${response.status}): ${errText}`);
    }
  }

  /**
   * P3-M2: record age used by merge-mode comparisons — updatedAt,
   * falling back to createdAt, missing/unparseable counts as 0.
   * Identical semantics to StorageManagerService.recordTimestamp
   * (the P6 file-import merge) so both restore paths agree.
   */
  private static recordTimestamp(record: { updatedAt?: string; createdAt?: string }): number {
    const t = Date.parse(record?.updatedAt ?? record?.createdAt ?? '');
    return Number.isFinite(t) ? t : 0;
  }

  /**
   * P3-M2: timestamp-aware merge of incoming records into a table,
   * mirroring StorageManagerService.importDatabase's mergeInto:
   * a record is added when its id is new locally, replaces the
   * local copy only when it is strictly NEWER, and is skipped
   * when the local copy is the same age or newer — restoring an
   * old Drive backup can no longer silently roll back newer
   * local records (the pre-fix merge was a blind bulkPut).
   * `incomingTimestamps` supplies pre-mutation ages for records
   * whose updatedAt gets backfilled during validation.
   */
  private static async mergeRecordsByTimestamp<T extends { id: string; updatedAt?: string; createdAt?: string }>(
    table: { toArray: () => Promise<T[]>; bulkPut: (records: T[]) => Promise<unknown> },
    incoming: T[],
    options?: {
      incomingTimestamps?: Map<string, number>;
      prepare?: (record: T, local?: T) => T;
    },
  ): Promise<{ written: T[]; added: number; updated: number; skipped: number }> {
    if (incoming.length === 0) {
      return { written: [], added: 0, updated: 0, skipped: 0 };
    }
    const localById = new Map((await table.toArray()).map((r) => [r.id, r]));
    const toPut: T[] = [];
    let added = 0;
    let updated = 0;
    let skipped = 0;
    for (const record of incoming) {
      const local = localById.get(record.id);
      if (!local) {
        toPut.push(options?.prepare ? options.prepare(record, undefined) : record);
        added++;
      } else if (
        (options?.incomingTimestamps?.get(record.id) ?? this.recordTimestamp(record)) >
        this.recordTimestamp(local)
      ) {
        toPut.push(options?.prepare ? options.prepare(record, local) : record);
        updated++;
      } else {
        skipped++;
      }
    }
    if (toPut.length > 0) {
      await table.bulkPut(toPut);
    }
    return { written: toPut, added, updated, skipped };
  }

  /**
   * Restores a backup payload into IndexedDB safely using transactional operations.
   * Supports mode: 'merge' (default, non-destructive upsert) or 'replace' (clears existing tables first).
   * Merge mode is timestamp-aware (P3-M2): per record, the backup copy wins
   * only when it is newer than the local copy, exactly like file import.
   * Validates schemaVersion, structural integrity, and user authorization before committing.
   */
  static async restoreToIndexedDb(
    backupData: unknown,
    options?: { mode?: 'merge' | 'replace'; expectedUserUid?: string }
  ): Promise<DriveRestoreSummary> {
    if (!backupData || typeof backupData !== 'object') {
      throw new Error('Invalid backup file format: Payload is empty or corrupted.');
    }
    // Wave Y1 (audit #24 / A#2): the payload arrives as unknown
    // and is narrowed record-by-record through the
    // backupRecords guards below — nothing reaches a Dexie
    // write as an untyped value any more.
    const raw = backupData as RawDriveBackup;

    if (
      !Array.isArray(raw.matches) &&
      !Array.isArray(raw.teams) &&
      !Array.isArray(raw.tournaments) &&
      !Array.isArray(raw.grounds)
    ) {
      throw new Error('Invalid Cric Scorer Pro backup structure: No matches, teams, tournaments, or grounds found.');
    }

    if (raw.app && raw.app !== 'Cric Scorer Pro' && raw.app !== 'cric-scorer-pro') {
      throw new Error(`Invalid Cric Scorer Pro backup structure: Unknown application signature (${raw.app}).`);
    }

    // Schema version check and migration support (support v1, v2, and v3)
    const schemaVersion = raw.schemaVersion ?? 1;
    if (typeof schemaVersion === 'number' && schemaVersion > 3) {
      throw new Error(`Unsupported backup schema version (${schemaVersion}). Please update Cric Scorer Pro.`);
    }

    // User ownership verification: prevent cross-account data pollution
    if (options?.expectedUserUid) {
      if (raw.userUid && raw.userUid !== options.expectedUserUid) {
        throw new Error(
          `Unauthorized backup: This backup belongs to another user (${raw.userUid}). Cannot restore to account (${options.expectedUserUid}).`
        );
      }
      // Bug hunt 3 D3-3: the per-record check used to cover
      // matches only — another account's teams/tournaments/
      // grounds passed and were re-uploaded under the current
      // account. Every entity type is checked now (the file
      // import in StorageManagerService checks identically).
      const ownershipChecked: unknown[] = [
        ...(Array.isArray(raw.matches) ? raw.matches : []),
        ...(Array.isArray(raw.teams) ? raw.teams : []),
        ...(Array.isArray(raw.tournaments) ? raw.tournaments : []),
        ...(Array.isArray(raw.grounds) ? raw.grounds : []),
      ];
      for (const record of ownershipChecked) {
        const recordUid = recordUidOf(record);
        if (recordUid && recordUid !== options.expectedUserUid) {
          throw new Error('Unauthorized backup: Payload contains records belonging to a different user.');
        }
      }
    }

    const rawMatches: unknown[] = Array.isArray(raw.matches) ? raw.matches : [];
    const rawTeams: unknown[] = Array.isArray(raw.teams) ? raw.teams : [];
    const rawTournaments: unknown[] = Array.isArray(raw.tournaments) ? raw.tournaments : [];
    const rawEvents: unknown[] = Array.isArray(raw.matchEvents) ? raw.matchEvents : [];
    const rawGrounds: unknown[] = Array.isArray(raw.grounds) ? raw.grounds : [];

    // Bug hunt 3 D3-2: sync conflict branches
    // (`<id>_local_conflict_<ts>`, syncStatus 'CONFLICT') are
    // ordinary rows in the source tables, so backups contain
    // them. The file import drops them (D-L4); this path had no
    // filtering at all, so a branch restored as a standalone
    // "(Local Conflict)" record and was queued for upload as a
    // phantom duplicate cloud record. Drop branches of every
    // entity type here too, with the branch matches' events.
    const isConflictBranch = (r: unknown): boolean =>
      isRecordLike(r) &&
      typeof r.id === 'string' &&
      (r.id.includes('_local_conflict_') || r.syncStatus === 'CONFLICT');
    const conflictMatchIds = new Set(
      rawMatches
        .filter(isConflictBranch)
        .map((m) => (m as { id: string }).id),
    );

    // Structural integrity validation & v1 -> v2 -> v3 migration.
    // Wave Y1: matches/events keep the Drive path's legacy
    // identity-only contract (see isDriveMatchRecord); teams,
    // tournaments and grounds now pass the same structural
    // guards as the file import. Kept matches are sanitised
    // like the file import's: embedded sharing fields stripped
    // (a backup must never install a scorer list or claim) and
    // timestamps clamped to the restore instant BEFORE the
    // P3-M2 age capture, so a future-dated record cannot win
    // every merge by default.
    const validMatches: MatchScorecard[] = rawMatches.filter(
      (m): m is MatchScorecard =>
        isDriveMatchRecord(m) && hasValidEmbeddedEvents(m) && !isConflictBranch(m),
    );
    const nowIso = new Date().toISOString();
    for (const m of validMatches) {
      stripEmbeddedSharingFields(m);
      clampRecordTimestamps(m, nowIso);
    }
    // P3-M2: capture each match's age BEFORE the updatedAt backfill
    // below — backfilling a missing updatedAt with "now" would make
    // every legacy backup record look brand-new and defeat the
    // merge comparison.
    const matchTimestamps = new Map<string, number>();
    for (const m of validMatches) {
      matchTimestamps.set(m.id, this.recordTimestamp(m));
    }
    for (const m of validMatches) {
      if (!m.updatedAt) {
        m.updatedAt = new Date().toISOString();
      }
    }

    const validTeams: SavedTeam[] = rawTeams.filter(
      (t): t is SavedTeam => isValidBackupTeam(t) && !isConflictBranch(t),
    );
    for (const t of validTeams) {
      clampRecordTimestamps(t, nowIso);
      // F9-β2: storage is object-form — normalise restored players,
      // preserving the ids recorded in the backup (string-era backups
      // gain fresh ids here and keep them via the Dexie v4 upgrade's
      // id pass-through on any later re-save path).
      t.players = normalizeTeamPlayers(t.players);
    }

    // D-3: every record this restore writes is PENDING until
    // THIS device's queued UPSERT for it is acknowledged. This
    // used to backfill a missing syncStatus to 'SYNCED' (and
    // otherwise kept the backup's), so restored data claimed
    // to be safe in the cloud while nothing ever uploaded it —
    // pulls only iterate remote documents and never push
    // local-only records. The enqueue happens after the
    // transaction (enqueueRestoredForSync below).
    for (const m of validMatches) m.syncStatus = 'PENDING';
    for (const t of validTeams) t.syncStatus = 'PENDING';

    const validTournaments: Tournament[] = rawTournaments.filter(
      (tr): tr is Tournament => isValidBackupTournament(tr) && !isConflictBranch(tr),
    );
    for (const tr of validTournaments) clampRecordTimestamps(tr, nowIso);
    const validMatchEvents: DomainEvent[] = rawEvents.filter(
      (e): e is DomainEvent => isDriveEventRecord(e) && !conflictMatchIds.has(e.matchId),
    );
    // Bug Hunt 6 BH6-22: the same event-timestamp clamp the
    // file import applies — one future-dated event must not
    // future-date the rebuilt match on this path either.
    clampEventTimestamps(validMatchEvents, Date.parse(nowIso));
    const validGrounds: CricketGround[] = rawGrounds.filter(
      (g): g is CricketGround => isValidBackupGround(g) && !isConflictBranch(g),
    );
    for (const g of validGrounds) clampRecordTimestamps(g, nowIso);
    // D-3 (continued from above): tournaments and grounds get
    // the same PENDING treatment once they exist.
    for (const tr of validTournaments) tr.syncStatus = 'PENDING';
    for (const g of validGrounds) g.syncStatus = 'PENDING';

    // Bug Hunt 6 BH6-23: dropped accounting, mirroring the
    // file import — every raw record that did not survive its
    // guard/conflict filter counts once, whatever the reason.
    const droppedCount =
      rawMatches.length - validMatches.length +
      (rawTeams.length - validTeams.length) +
      (rawTournaments.length - validTournaments.length) +
      (rawGrounds.length - validGrounds.length) +
      (rawEvents.length - validMatchEvents.length);

    let writtenMatches: MatchScorecard[] = [];
    let writtenTeams: SavedTeam[] = [];
    let writtenTournaments: Tournament[] = [];
    let writtenGrounds: CricketGround[] = [];
    let writtenMatchEventsCount = 0;
    let writtenTeamsCount = 0;
    let writtenTournamentsCount = 0;
    let writtenGroundsCount = 0;
    let detail = { added: 0, updated: 0, skipped: 0 };

    // Atomic transaction: If any error occurs, Dexie automatically rolls back and preserves all local data
    // Bug hunt 2026-11-26 D-M4: db.sync_queue joins the
    // transaction so REPLACE can clear it (see StorageManagerService).
    await db.transaction('rw', [db.matches, db.match_events, db.teams, db.tournaments, db.grounds, db.app_metadata, db.sync_queue], async () => {
      if (options?.mode === 'replace') {
        await db.matches.clear();
        await db.match_events.clear();
        await db.teams.clear();
        await db.tournaments.clear();
        await db.grounds.clear();
        await db.sync_queue.clear();

        if (validMatches.length > 0) {
          await db.matches.bulkPut(validMatches);
        }
        if (validMatchEvents.length > 0) {
          await db.match_events.bulkPut(validMatchEvents);
        }
        if (validTeams.length > 0) {
          await db.teams.bulkPut(validTeams);
        }
        if (validTournaments.length > 0) {
          await db.tournaments.bulkPut(validTournaments);
        }
        if (validGrounds.length > 0) {
          await db.grounds.bulkPut(validGrounds);
        }

        writtenMatches = validMatches;
        writtenTeams = validTeams;
        writtenTournaments = validTournaments;
        writtenGrounds = validGrounds;
        writtenMatchEventsCount = validMatchEvents.length;
        writtenTeamsCount = validTeams.length;
        writtenTournamentsCount = validTournaments.length;
        writtenGroundsCount = validGrounds.length;
        detail = {
          added: validMatches.length + validTeams.length + validTournaments.length + validGrounds.length,
          updated: 0,
          skipped: 0,
        };
      } else {
        // P3-M2 merge: timestamp-aware per record, mirroring the
        // P6-hardened file import (StorageManagerService.importDatabase).
        const matchResult = await this.mergeRecordsByTimestamp(db.matches, validMatches, {
          incomingTimestamps: matchTimestamps,
        });
        writtenMatches = matchResult.written;

        // Match events follow the matches actually written (P6 semantics).
        const writtenMatchIds = new Set(writtenMatches.map((m) => m.id));
        const eventsToWrite = validMatchEvents.filter((e) => writtenMatchIds.has(e.matchId));
        if (eventsToWrite.length > 0) {
          await db.match_events.bulkPut(eventsToWrite);
        }
        writtenMatchEventsCount = eventsToWrite.length;

        // D-5: converge event DELETIONS, mirroring file import
        // (StorageManagerService, correctness finding 6) and the
        // sync pull (P3-H2). This merge used to be additive only,
        // so a ball deleted locally after the backup was taken
        // survived a merge restore over the diverged database
        // and was replayed on the next rebuild — the ghost-ball
        // bug class, left open on this path. Same guard as the
        // other paths: only for a written match whose incoming
        // event list is non-empty.
        const incomingEventIdsByMatch = new Map<string, Set<string>>();
        for (const e of eventsToWrite) {
          const ids = incomingEventIdsByMatch.get(e.matchId) ?? new Set<string>();
          ids.add(e.eventId);
          incomingEventIdsByMatch.set(e.matchId, ids);
        }
        for (const [matchId, incomingIds] of incomingEventIdsByMatch) {
          const localEvents = await db.match_events.where('matchId').equals(matchId).toArray();
          const staleIds = localEvents
            .filter((e) => !incomingIds.has(e.eventId))
            .map((e) => e.eventId);
          if (staleIds.length > 0) {
            await db.match_events.bulkDelete(staleIds);
          }
        }

        const teamResult = await this.mergeRecordsByTimestamp(db.teams, validTeams, {
          // Preserve stable player ids from the local copy on merge,
          // exactly as the file-import merge does.
          prepare: (record, local) => ({
            ...record,
            players: normalizeTeamPlayers(record.players, local?.players),
          }),
        });
        writtenTeams = teamResult.written;
        writtenTeamsCount = teamResult.written.length;

        const tournamentResult = await this.mergeRecordsByTimestamp(db.tournaments, validTournaments);
        writtenTournaments = tournamentResult.written;
        writtenTournamentsCount = tournamentResult.written.length;

        const groundResult = await this.mergeRecordsByTimestamp(db.grounds, validGrounds);
        writtenGrounds = groundResult.written;
        writtenGroundsCount = groundResult.written.length;

        detail = {
          added: matchResult.added + teamResult.added + tournamentResult.added + groundResult.added,
          updated: matchResult.updated + teamResult.updated + tournamentResult.updated + groundResult.updated,
          skipped: matchResult.skipped + teamResult.skipped + tournamentResult.skipped + groundResult.skipped,
        };
      }

      // If an ongoing match was actually restored, update active match pointer
      if (writtenMatches.length > 0) {
        const ongoingMatch = writtenMatches.find((m) => m.status === 'ONGOING');
        if (ongoingMatch) {
          await db.app_metadata.put({
            key: 'last_active_match_id',
            value: ongoingMatch.id,
            updatedAt: new Date().toISOString(),
          });
        }
      }
    });

    // D-3: queue an UPSERT for every record the restore wrote,
    // so restored data reaches the cloud from this device.
    // Runs after (never inside) the Dexie transaction.
    await this.enqueueRestoredForSync({
      matches: writtenMatches,
      teams: writtenTeams,
      tournaments: writtenTournaments,
      grounds: writtenGrounds,
    });

    return {
      matchesCount: writtenMatches.length,
      teamsCount: writtenTeamsCount,
      tournamentsCount: writtenTournamentsCount,
      matchEventsCount: writtenMatchEventsCount,
      groundsCount: writtenGroundsCount,
      detail,
      dropped: droppedCount,
    };
  }

  /**
   * D-3: queue sync UPSERTs for the records a restore wrote
   * (mirrors StorageManagerService.enqueueRestoredForSync).
   * Works signed-out — queueMutation needs no session; the
   * records are already stored PENDING, the honest state if
   * queueing itself fails. Lazy dynamic import keeps this
   * service out of SyncEngine's static import graph.
   * Best-effort: a queue failure never fails a completed
   * restore.
   */
  private static async enqueueRestoredForSync(written: {
    matches: MatchScorecard[];
    teams: SavedTeam[];
    tournaments: Tournament[];
    grounds: CricketGround[];
  }): Promise<void> {
    const total =
      written.matches.length +
      written.teams.length +
      written.tournaments.length +
      written.grounds.length;
    if (total === 0) return;
    try {
      const { SyncEngine } = await import('../sync/SyncEngine');
      for (const m of written.matches) {
        await SyncEngine.queueMutation('UPSERT_MATCH', m, m.id);
      }
      for (const t of written.teams) {
        await SyncEngine.queueMutation('UPSERT_TEAM', t, t.id);
      }
      for (const t of written.tournaments) {
        await SyncEngine.queueMutation('UPSERT_TOURNAMENT', t, t.id);
      }
      for (const g of written.grounds) {
        await SyncEngine.queueMutation('UPSERT_GROUND', g, g.id);
      }
    } catch (err) {
      console.warn('GoogleDriveService: Failed to queue restored records for sync', err);
    }
  }
}
