/**
 * SyncEngine — Enterprise Offline-First Cloud Synchronization Engine
 * 
 * Features:
 * - Durable outbox queue processing (FIFO)
 * - Exponential backoff with jitter on retry
 * - Rate-limit (HTTP 429) & transient error mitigation
 * - Operation coalescing for high-frequency ball scoring
 * - Bi-directional synchronization with non-destructive conflict branching
 * - Real backend reachability detection (distinguishing network adapter from server availability)
 * - Observable synchronization state for non-intrusive UI indicators
 * - Multi-trigger sync: init, online, visibility change, focus, mutation queue, background sync
 * - Lifecycle resource management (zero memory or timer leaks)
 *
 * Wave Y2 (audit 2026-12-05 #10) — the two backends now DIVERGE
 * deliberately in how a match's event history is stored:
 *  - Firestore is the cap-safe, incremental store: the match
 *    document carries a LIGHT scorecard_data (no embedded event
 *    array), and the event log lives in
 *    matches/{id}/eventChunks/{chunkId} documents (100 events
 *    per version-range chunk, checksum-gated re-upload — see
 *    eventChunks.ts). No single document can approach
 *    Firestore's 1 MiB limit, and a quiet sync cycle uploads no
 *    chunks at all.
 *  - Supabase remains the FULL-PAYLOAD MIRROR, unchanged: its
 *    scorecard_data still embeds the complete event list
 *    (Postgres text has no 1 MiB cliff at these sizes, and the
 *    mirror's applied schema is unverified — audit B — so its
 *    write shape is not the place to innovate). Pulls from
 *    Supabase therefore keep reading embedded events, while
 *    Firestore pulls dual-read: chunks when they exist
 *    (authoritative), embedded events when they don't
 *    (pre-Y2 documents).
 */

import type { Table } from 'dexie';
import { db, SyncQueueRecord, SavedTeam } from '../database/dexie-db';
import { supabase, getSupabaseClient, setSupabaseAuthToken, checkSupabaseConfigured } from '../auth/supabase';
import { auth, checkFirebaseConfigured, isPlaceholderOrEmpty } from '../auth/firebase';
import { MatchScorecard, CricketGround } from '@/domain/cricket/types';
import { Tournament } from '@/domain/tournament/types';
import { resolveTournamentFormat } from '@/domain/tournament/shared';
import { normalizeTeamPlayers } from '@/domain/teams/playerIdentity';
import { StorageManagerService } from '../storage/StorageManagerService';
import {
  assembleEventChunks,
  chunkSetIsAuthoritative,
  planEventChunkWrites,
  utf8ByteLength,
  EVENT_CHUNK_COUNT_KEY,
  type PlannedEventChunk,
} from './eventChunks';
import { reportError } from '@/lib/errorReporter';
import { randomIdToken } from '@/lib/uniqueId';
import {
  validatePulledRecord,
  validatePulledEvents,
  type PulledRecordKind,
} from '../storage/backupRecords';

export type SyncState = 'OFFLINE' | 'SYNCING' | 'SYNCED' | 'PENDING' | 'ERROR';

export interface AuthenticatedSession {
  provider: 'firebase' | 'supabase';
  uid: string;
  token: string;
}

export interface SyncStatusSnapshot {
  state: SyncState;
  pendingCount: number;
  failedCount: number;
  failedError: string | null;
  /** PENDING ops intentionally not executed under the current
   * session because they were queued by a different user
   * (P3-H1). They drain when their owner signs in. */
  heldCount: number;
  lastSyncedAt: Date | null;
  errorMessage: string | null;
  isOnline: boolean;
  isServerReachable: boolean;
}

/**
 * Conflict resolution (pick-a-version): when a pull would
 * overwrite a record that still has unsynced local work, the
 * local version is preserved as a branch record with
 * syncStatus 'CONFLICT' and id `<primary>_local_conflict_<ts>`
 * (see conflictBranchIdFor). listConflicts surfaces those
 * branches to the user; resolveConflict applies their choice.
 */
export type SyncConflictEntityType = 'match' | 'team' | 'tournament' | 'ground';

export type SyncConflictChoice = 'keep-local' | 'keep-remote';

export interface SyncConflictItem {
  /** Id of the preserved branch record. */
  branchId: string;
  /** Id of the primary record the branch belongs to. */
  primaryId: string;
  entityType: SyncConflictEntityType;
  /** Display name with the "(Local Conflict)" suffix removed. */
  name: string;
  updatedAt: string | null;
}

type SyncListener = (snapshot: SyncStatusSnapshot) => void;

/**
 * Phase 3.1a (legacy path, Wave R2): copies the sharing fields
 * from a Firestore match document's TOP LEVEL onto a pulled
 * scorecard. Wave R2 moved the cloud truth to the sharing/state
 * SUBDOCUMENT (applySharingState below); this remains ONLY as
 * the fallback for a PRE-MIGRATION document whose subdocument
 * does not exist yet — the owner pull migrates such a document
 * on sight (see migrateLegacySharing), after which the top
 * level is gone for good. Absent keys leave the scorecard
 * untouched (pre-sharing documents stay exactly as before).
 */
export function applyCloudSharingFields(
  scorecard: MatchScorecard,
  data: Record<string, unknown>,
): void {
  if (Array.isArray(data.scorerUids)) {
    scorecard.scorerUids = data.scorerUids.filter(
      (entry): entry is string => typeof entry === 'string',
    );
  }
  if ('activeScorerUid' in data) {
    scorecard.activeScorerUid =
      typeof data.activeScorerUid === 'string' ? data.activeScorerUid : null;
  }
  if ('activeScorerClaimedAt' in data) {
    scorecard.activeScorerClaimedAt =
      typeof data.activeScorerClaimedAt === 'string' ? data.activeScorerClaimedAt : null;
  }
}

/** The only keys a sharing/state subdocument may carry (Wave
 * R2). fetchSharingState uses the same set as a sanity guard:
 * a document carrying any other key is not a sharing state
 * (defensive — the rules already lock the shape on write). */
export const SHARING_STATE_KEYS: readonly string[] = [
  'scorerUids',
  'activeScorerUid',
  'activeScorerClaimedAt',
  'inviteToken',
  'joinToken',
];

/**
 * Wave R2: copies sharing state from a matches/{id}/sharing/state
 * subdocument onto a pulled scorecard. The subdocument is the
 * ONLY cloud truth for sharing now, so — unlike the legacy
 * top-level fallback above — a PRESENT subdocument fully
 * determines the local fields, including clearing a claim the
 * blob still carries (absent claim keys mean unclaimed).
 * activeScorerClaimedAt rides the subdocument as an epoch-ms
 * NUMBER; the local record keeps its ISO string, converted
 * here. inviteToken/joinToken never enter the local record —
 * the Dexie shape is unchanged by the migration.
 */
export function applySharingState(
  scorecard: MatchScorecard,
  state: Record<string, unknown>,
): void {
  scorecard.scorerUids = Array.isArray(state.scorerUids)
    ? state.scorerUids.filter(
        (entry): entry is string => typeof entry === 'string',
      )
    : [];
  scorecard.activeScorerUid =
    typeof state.activeScorerUid === 'string' ? state.activeScorerUid : null;
  const claimedAt = state.activeScorerClaimedAt;
  scorecard.activeScorerClaimedAt =
    typeof claimedAt === 'number' && Number.isFinite(claimedAt) && claimedAt > 0
      ? new Date(claimedAt).toISOString()
      : typeof claimedAt === 'string'
        ? claimedAt
        : null;
}

/** True when a pulled match document still carries any of the
 * legacy top-level sharing keys (Wave R2 migration trigger). */
export function hasLegacyTopLevelSharing(
  data: Record<string, unknown>,
): boolean {
  return (
    'scorerUids' in data ||
    'activeScorerUid' in data ||
    'activeScorerClaimedAt' in data
  );
}

/**
 * Bug Hunt 6 BH6-01/02: the DELTA a queued UPSERT_MATCH_SHARING
 * op intends, recorded by MatchSharingService at queue time.
 * The op's payload keeps the full post-change snapshot
 * (scorerUids / claim fields) for backward compatibility, and
 * the delta records the list as it was BEFORE the change
 * (baseScorerUids) plus which parts the change touches. At
 * execution the engine derives adds = snapshot − base and
 * removes = base − snapshot and applies them onto the CURRENT
 * cloud state, so a scorer who joined after the op was queued
 * is never evicted by it and a scorer removed elsewhere is
 * never resurrected by it (the pre-BH6 executor wrote the
 * snapshot wholesale). claimTouched distinguishes "this change
 * sets/clears the claim" from "the claim is not mine to move";
 * claimOnly marks a non-owner claim op, whose write must never
 * carry scorerUids at all (BH6-16 — the rules' scorer branch
 * denies any diff touching the list). Ops queued by older
 * builds carry no sharingDelta and take the legacy path in the
 * executor.
 */
export interface SharingOpDelta {
  baseScorerUids: string[];
  claimTouched: boolean;
  claimOnly: boolean;
}

/** The scorer list a sharing/state-shaped record carries,
 * normalised to usable uid strings. */
export function sharingStateScorerUids(
  state: Record<string, unknown> | null | undefined,
): string[] {
  if (!state || !Array.isArray(state.scorerUids)) return [];
  return state.scorerUids.filter(
    (entry): entry is string => typeof entry === 'string' && entry.length > 0,
  );
}

/** Ball-by-ball domain events ride along on stored and synced scorecard
 * payloads without being part of the MatchScorecard type. Reads them
 * structurally so replication code never needs an any-cast. */
export function scorecardEvents(payload: unknown): unknown[] | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const events = (payload as { events?: unknown }).events;
  return Array.isArray(events) ? events : undefined;
}

/** Attempts a queued operation gets before it is parked as FAILED
 * (F12-1 hardening): enough for transient network failures to heal,
 * few enough that a permanently invalid operation cannot block the
 * FIFO queue for long. */
export const MAX_SYNC_OP_ATTEMPTS = 5;

/**
 * Wave Y2 (audit #10) size guard: the Firestore match document
 * write is refused — before any network call — when the
 * serialized document exceeds this many bytes. With the light
 * (event-free) scorecard_data the document is ~60 KB by
 * construction, so the guard is a safety net, not a limit users
 * meet: it converts a would-be opaque Firestore rejection at
 * the 1 MiB document cap (which parked the op with a cryptic
 * error at the end of the longest matches) into a clear,
 * reported failure the moment anything unexpected bloats the
 * payload. The byte count is the JSON serialization length —
 * Firestore's own encoding differs in detail, but at this
 * threshold the two agree on the only question that matters:
 * "anywhere near the cap?"
 */
export const MATCH_DOC_SIZE_GUARD_BYTES = 800_000;

/**
 * Wave Y1 (audit #7): automatic revival of parked FAILED ops.
 * Parking used to be a one-way street — the online / startup /
 * visibility triggers only process PENDING ops, so an op parked
 * during a long outage stayed parked until the user found the
 * manual retry button on the Profile page (silent, permanent
 * cloud divergence). syncNow now revives eligible FAILED ops
 * before draining the queue, under a capped budget so a
 * permanently-invalid op cannot loop forever:
 *  - at most MAX_AUTO_REVIVES_PER_WINDOW revivals per rolling
 *    AUTO_REVIVE_WINDOW_MS (24 h) window, counted from the op's
 *    own autoReviveAts stamps;
 *  - only when the last attempt is at least
 *    AUTO_REVIVE_MIN_AGE_MS (30 min) old, so a fresh failure is
 *    not instantly retried by the next heartbeat.
 * The manual Profile retry (retryFailed) bypasses the budget
 * entirely and resets the window.
 */
export const MAX_AUTO_REVIVES_PER_WINDOW = 3;
export const AUTO_REVIVE_WINDOW_MS = 24 * 60 * 60 * 1000;
export const AUTO_REVIVE_MIN_AGE_MS = 30 * 60 * 1000;

/**
 * Firestore rejects `undefined` field values anywhere in a document
 * (setDoc throws "Unsupported field value: undefined"), while the
 * app's own records use undefined for not-yet-present data — most
 * ordinarily a match whose second innings has not started
 * (scorecard_data.secondInnings, F12-1). Strip undefined deeply at
 * the write boundary: object keys whose value is undefined are
 * dropped (undefined is equivalent to absent), undefined array
 * ELEMENTS become null (Firestore arrays cannot hold undefined;
 * null keeps indices stable), and non-plain values (Date, class
 * instances) pass through untouched. Applied at EXECUTION time so
 * operations queued before this fix are sanitised too.
 */
export function stripUndefinedForFirestore<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) =>
      item === undefined ? null : stripUndefinedForFirestore(item),
    ) as T;
  }
  if (value !== null && typeof value === 'object') {
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[key] = stripUndefinedForFirestore(v);
    }
    return out as T;
  }
  return value;
}

/**
 * Bug Hunt 6 BH6-09: opposite-operation pairs for outbox
 * cancellation. Queueing one side removes PENDING/FAILED rows
 * of the other side for the same entity — the user's LATEST
 * intent wins, and a parked op can never resurrect state a
 * later opposite op already superseded (a FAILED UPSERT
 * reviving after the match was deleted; a FAILED DELETE
 * reviving after the record was re-created). A match's sharing
 * ops belong to the match: a DELETE_MATCH cancels them too,
 * and either match upsert flavour cancels a parked
 * DELETE_MATCH.
 */
const OPPOSITE_OP_TYPES: Partial<
  Record<SyncQueueRecord['operationType'], SyncQueueRecord['operationType'][]>
> = {
  DELETE_MATCH: ['UPSERT_MATCH', 'UPSERT_MATCH_SHARING'],
  UPSERT_MATCH: ['DELETE_MATCH'],
  UPSERT_MATCH_SHARING: ['DELETE_MATCH'],
  DELETE_TEAM: ['UPSERT_TEAM'],
  UPSERT_TEAM: ['DELETE_TEAM'],
  DELETE_TOURNAMENT: ['UPSERT_TOURNAMENT'],
  UPSERT_TOURNAMENT: ['DELETE_TOURNAMENT'],
  DELETE_GROUND: ['UPSERT_GROUND'],
  UPSERT_GROUND: ['DELETE_GROUND'],
};

export class SyncEngine {
  private static debounceTimer: any = null;
  private static periodicTimer: any = null;
  private static retryTimer: any = null;
  private static retryAttempt = 0;
  private static isSyncing = false;
  /** Offline Phase 2 (2026-12-21): orphan-reconciliation latch. */
  private static isReconcilingOrphans = false;
  /** Bug Hunt 8 S7: a sync trigger that arrived mid-sync. */
  private static syncRequestedWhileSyncing = false;
  /** Bug Hunt 7 (2026-12-08): attempt generation for the syncNow
   * watchdog — a late-settling attempt must never clear a newer
   * attempt's latch. */
  private static syncAttemptSeq = 0;
  /** How long one syncNow attempt may run before the watchdog
   * releases its latch (a never-settling remote await — the
   * 2026-12-07 outage class — must not park sync for the whole
   * session). Public so tests can shrink it. */
  static syncWatchdogMs = 60_000;
  private static lastSyncedAt: Date | null = null;
  private static lastErrorMessage: string | null = null;
  private static isServerReachable = false;
  // P3-L5: brief cache for the Firebase reachability probe so
  // the 60 s heartbeat doesn't hammer the Firestore REST base.
  private static firebaseProbeCache: { at: number; reachable: boolean } | null = null;
  private static readonly FIREBASE_PROBE_CACHE_MS = 30 * 1000;
  // P3-L4: one-shot delay handed from a 429 response's
  // Retry-After header to the next scheduleRetry() call.
  private static pendingRetryAfterMs: number | null = null;
  // P3-M4: message of the most recent queueMutation failure,
  // consumed by recordQueueFailure().
  private static lastQueueFailureMessage: string | null = null;
  private static listeners: Set<SyncListener> = new Set();

  // Jittered backoff parameters: base 2s, max 60s
  private static baseDelayMs = 2000;
  private static maxDelayMs = 60000;
  private static maxRetries = 10;

  // Event handlers for clean lifecycle teardown
  private static onlineHandler: (() => void) | null = null;
  private static offlineHandler: (() => void) | null = null;
  private static visibilityHandler: (() => void) | null = null;
  private static swMessageHandler: ((event: MessageEvent) => void) | null = null;

  /**
   * Initializes the synchronization engine, attaches lifecycle listeners,
   * registers background sync handlers, and performs initial queue reconciliation.
   */
  static init(): void {
    if (typeof window === 'undefined') return;

    // Clean up any existing listeners/timers first
    this.stop();

    // 1. Online listener on window
    this.onlineHandler = () => {
      this.notifyListeners();
      this.checkServerReachability().then((reachable) => {
        if (reachable) {
          this.scheduleSync(500);
        }
      });
    };
    window.addEventListener('online', this.onlineHandler);

    // Offline Phase 2: going offline must flip the indicator
    // immediately — without this it kept showing SYNCED/PENDING
    // until the next queue write happened to notify.
    this.offlineHandler = () => {
      this.isServerReachable = false;
      void this.notifyListeners();
    };
    window.addEventListener('offline', this.offlineHandler);

    // 2. Foreground Visibility listener on document
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      this.visibilityHandler = () => {
        if (document.visibilityState === 'visible' && navigator.onLine) {
          this.scheduleSync(1000);
        }
      };
      document.addEventListener('visibilitychange', this.visibilityHandler);
    }

    // 3. Service Worker Background Sync message listener
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      this.swMessageHandler = (event: MessageEvent) => {
        if (event.data?.type === 'TRIGGER_BACKGROUND_SYNC') {
          this.syncNow();
        }
      };
      navigator.serviceWorker.addEventListener('message', this.swMessageHandler);
    }

    // 4. Periodic heartbeat sync (every 60 seconds when online)
    this.periodicTimer = setInterval(() => {
      if (typeof navigator !== 'undefined' && navigator.onLine && !this.isSyncing) {
        this.syncNow();
      }
    }, 60 * 1000);

    // Initial check and reconciliation
    this.checkPendingAndNotify();
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      this.scheduleSync(1000);
    }
  }

  /**
   * Complete lifecycle teardown: cleans all timers, intervals, and event listeners.
   */
  static stop(): void {
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    if (this.onlineHandler && typeof window !== 'undefined') {
      window.removeEventListener('online', this.onlineHandler);
      this.onlineHandler = null;
    }

    if (this.offlineHandler && typeof window !== 'undefined') {
      window.removeEventListener('offline', this.offlineHandler);
      this.offlineHandler = null;
    }

    if (this.visibilityHandler && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
      this.visibilityHandler = null;
    }

    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && this.swMessageHandler) {
      navigator.serviceWorker.removeEventListener('message', this.swMessageHandler);
      this.swMessageHandler = null;
    }

    this.retryAttempt = 0;
    this.isSyncing = false;
    this.firebaseProbeCache = null;
    this.pendingRetryAfterMs = null;
  }

  /**
   * Subscribes a listener to sync state changes.
   */
  static subscribe(listener: SyncListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot(0));
    this.checkPendingAndNotify();

    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Helper to notify all registered UI listeners with the latest state snapshot.
   */
  /**
   * Foreign-owner diagnosis (2026-12-08): the uid an operation
   * BELONGS to — its enqueue-time provenance stamp when present,
   * otherwise the owner stamped inside its payload (a match
   * scorecard carries its owner's uid). Null when neither exists
   * (guest / legacy ops), in which case nothing about ownership
   * can be proven and the op is treated as the session's own.
   */
  private static opOwnerUid(op: SyncQueueRecord): string | null {
    // Permission-denied park (2026-12-15): the payload owner is
    // the ownership truth the Firestore rules enforce, so it
    // outranks the enqueue provenance stamp. Preferring the
    // stamp meant a foreign match misstamped with the session
    // uid (enqueued/coalesced under another sign-in) was never
    // reclassified to the held lane — it burned its attempts
    // and parked red. Same truth autoReviveFailedOps already
    // corrects stamps from.
    const payloadUserId = (op.payload as { userId?: unknown } | null)?.userId;
    if (typeof payloadUserId === 'string' && payloadUserId) return payloadUserId;
    return op.userId ?? null;
  }

  /**
   * Bug Hunt 8 S1 refinement: an op is held for a session when
   * its payload owner is another account — EXCEPT a shared
   * match the session legitimately co-scores (listed in
   * scorerUids or holding the active claim): that push is the
   * multi-scorer feature working as designed, and the executor
   * preserves the owner's uid.
   */
  private static isHeldForSession(op: SyncQueueRecord, uid: string): boolean {
    const owner = this.opOwnerUid(op);
    if (!owner || owner === uid) return false;
    const payload = op.payload as
      | { scorerUids?: unknown; activeScorerUid?: unknown }
      | null;
    if (
      Array.isArray(payload?.scorerUids) &&
      payload.scorerUids.includes(uid)
    ) {
      return false;
    }
    if (payload?.activeScorerUid === uid) return false;
    return true;
  }

  /**
   * Permission-denied park (2026-12-15): a parked op whose last
   * failure was Firestore permission-denied and whose payload
   * carries NO owner uid (team/tournament/ground/delete ops —
   * the executor stamps the session uid, so a document created
   * under another sign-in denies by immutable-ownership rules,
   * yet ownership can never be proven from the op). Retrying
   * under this session deterministically denies again, so such
   * ops park CALM in the held lane: not counted as this
   * account's failure, not auto-revived into another red cycle,
   * never deleted, and still revivable by the manual retry
   * (e.g. after signing in with the owning account). A denial
   * whose payload owner IS known stays a genuine failure when
   * that owner is the session user.
   */
  private static isPermissionDeniedPark(op: SyncQueueRecord): boolean {
    const payloadUserId = (op.payload as { userId?: unknown } | null)?.userId;
    if (typeof payloadUserId === 'string' && payloadUserId) return false;
    if (op.errorCode === 'permission-denied') return true;
    // Ops parked by older builds carry no errorCode; the
    // Firestore message text is the only marker they have.
    return (
      !op.errorCode &&
      typeof op.errorMessage === 'string' &&
      op.errorMessage.includes('Missing or insufficient permissions')
    );
  }

  private static async notifyListeners(): Promise<void> {
    if (this.listeners.size === 0) return;
    try {
      const pendingOpsAll = await db.sync_queue.where('status').equals('PENDING').toArray();
      const failedOps = await db.sync_queue.where('status').equals('FAILED').sortBy('createdAt');
      // Foreign-owner partition (2026-12-08): a parked FAILED op
      // whose owner is a DIFFERENT signed-in user than the
      // current session is not a failure of this account's sync —
      // Firestore denies that write by design (the F12-era stuck
      // op that kept TAIMUR's banner on "Sync Failed — Missing or
      // insufficient permissions" while everything of his own
      // synced fine). Such ops count as HELD (they drain when
      // their owner signs in), never as failed. With no session
      // uid, ownership cannot be proven and every parked op
      // counts as failed, exactly as before.
      let currentUid: string | null = null;
      try {
        currentUid = auth?.currentUser?.uid ?? null;
      } catch {
        currentUid = null;
      }
      const ownFailedOps = currentUid
        ? failedOps.filter((op) => {
            // Permission-denied park (2026-12-15): unprovable-
            // ownership denials count as held, not failed.
            if (this.isPermissionDeniedPark(op)) return false;
            const owner = this.opOwnerUid(op);
            return owner === null || owner === currentUid;
          })
        : failedOps;
      const foreignFailedCount = failedOps.length - ownFailedOps.length;
      // Bug Hunt 8 S7: pendingCount is THIS account's actionable
      // work only. Held rows (foreign owner payload-first,
      // draft-tournament and non-Firebase sharing holds) count
      // as held, never double-counted as pending — a held-only
      // queue must not report PENDING forever.
      const isHeldPending = (op: SyncQueueRecord): boolean => {
        if (currentUid && this.isHeldForSession(op, currentUid)) return true;
        if (op.operationType === 'UPSERT_TOURNAMENT') {
          const teams = (op.payload as Tournament | undefined)?.teams;
          if (!Array.isArray(teams) || teams.length < 2) return true;
        }
        if (op.operationType === 'UPSERT_MATCH_SHARING' && !currentUid) return true;
        return false;
      };
      const heldPendingCount = pendingOpsAll.filter(isHeldPending).length;
      const pendingCount = pendingOpsAll.length - heldPendingCount;
      const heldCount = heldPendingCount + foreignFailedCount;
      const snapshot = this.getSnapshot(pendingCount, ownFailedOps.length, ownFailedOps[0]?.errorMessage ?? null, heldCount);
      for (const listener of this.listeners) {
        try {
          listener(snapshot);
        } catch {
          // Prevent listener errors from halting sync
        }
      }
    } catch {
      // IndexedDB query fallback
    }
  }

  private static async checkPendingAndNotify(): Promise<void> {
    await this.notifyListeners();
  }

  /**
   * Generates a sync snapshot based on current state.
   */
  /**
   * P3-H1: counts PENDING ops whose provenance uid belongs to a
   * different user than the one currently signed in. Such ops are
   * never executed under the current session (that would upload
   * one user's data into another user's account); they stay
   * queued until their owner signs in. Guest ops (userId null)
   * and legacy ops without provenance are never held.
   */
  private static async countHeldOps(): Promise<number> {
    let uid: string | null = null;
    try {
      uid = auth?.currentUser?.uid ?? null;
    } catch {
      uid = null;
    }
    if (!uid) return 0;
    try {
      const rows = await db.sync_queue.where('status').equals('PENDING').toArray();
      return rows.filter((r) => this.isHeldForSession(r, uid)).length;
    } catch {
      return 0;
    }
  }

  private static getSnapshot(pendingCount: number, failedCount = 0, failedError: string | null = null, heldCount = 0): SyncStatusSnapshot {
    const isOnline = typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? navigator.onLine
      : true;

    let state: SyncState = 'SYNCED';
    if (!isOnline) {
      state = 'OFFLINE';
    } else if (this.isSyncing) {
      state = 'SYNCING';
    } else if (this.lastErrorMessage || failedCount > 0) {
      state = 'ERROR';
    } else if (pendingCount > 0) {
      state = 'PENDING';
    } else {
      state = 'SYNCED';
    }

    return {
      state,
      pendingCount,
      failedCount,
      failedError,
      heldCount,
      lastSyncedAt: this.lastSyncedAt,
      errorMessage: this.lastErrorMessage ?? failedError,
      isOnline,
      isServerReachable: this.isServerReachable,
    };
  }

  /**
   * Debounces synchronization requests to prevent thrashing during fast user inputs.
   */
  static scheduleSync(delay = 1500): void {
    if (this.isSyncing) this.syncRequestedWhileSyncing = true;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.syncNow();
    }, delay);
  }

  private static lastIssuedStampMs = 0;

  /**
   * Generates a strictly monotonically increasing ISO timestamp for FIFO queue ordering.
   *
   * Bug Hunt 6 BH6-30: the previous two-counter scheme reset
   * its base whenever Date.now() advanced past lastCreatedAtMs
   * WITHOUT accounting for the sub-ms increments it had already
   * issued on top of that base — the stubbed sequence
   * [1000,1000,1000,1000,1002] produced 1000,1001,1002,1003,1002,
   * so a later op could sort BEFORE an earlier one and the
   * outbox FIFO could invert for same-entity ops. The single
   * high-water mark below can never issue a stamp at or below
   * any previously issued stamp, whatever the clock does.
   */
  private static generateMonotonicTimestamp(): string {
    const now = Date.now();
    const next =
      now > this.lastIssuedStampMs ? now : this.lastIssuedStampMs + 1;
    this.lastIssuedStampMs = next;
    return new Date(next).toISOString();
  }

  /** Sync-op metadata schema stamped on every queued op (P7). */
  private static readonly OP_SCHEMA_VERSION = 1;

  /**
   * Provenance for a newly queued op (P7, sync metadata S): the
   * op schema version, the currently signed-in uid (null for
   * guests — read synchronously from the auth instance, never a
   * token fetch on the save path), and this device's stable id.
   * Since the P3-H1 fix, execution DOES branch on the uid: an op
   * stamped with a non-null uid is only ever executed under that
   * same user's session (see syncNow / countHeldOps).
   */
  private static async opProvenance(): Promise<{
    schemaVersion: number;
    userId: string | null;
    deviceId: string;
  }> {
    let userId: string | null = null;
    try {
      userId = auth?.currentUser?.uid ?? null;
    } catch {
      userId = null;
    }
    const deviceId = await StorageManagerService.getOrCreateDeviceId().catch(() => 'dev_unknown');
    return { schemaVersion: this.OP_SCHEMA_VERSION, userId, deviceId };
  }

  /**
   * Durable, inspectable record of the most recent queue-write
   * failure (P3-M4): a save whose outbox insert failed used to
   * vanish silently, leaving the record "PENDING" forever with
   * no op behind it. Repositories call this when queueMutation
   * reports failure. Never throws.
   */
  static async recordQueueFailure(
    entityId: string | undefined,
    operationType: string,
    err?: unknown
  ): Promise<void> {
    // Prefer the error queueMutation just captured, so the
    // durable record carries the real failure, not a generic one.
    const captured = this.lastQueueFailureMessage;
    this.lastQueueFailureMessage = null;
    try {
      await db.app_metadata.put({
        key: 'sync_queue_error',
        value: {
          entityId: entityId ?? null,
          operationType,
          error:
            err instanceof Error
              ? err.message
              : err
                ? String(err)
                : (captured ?? 'Sync queue write failed'),
          at: new Date().toISOString(),
        },
        updatedAt: new Date().toISOString(),
      });
    } catch {
      // Best effort only — never mask the original failure.
    }
  }

  /**
   * Offline Phase 2 (2026-12-21): reconciliation sweep for the
   * non-atomic write→enqueue window. Repositories commit the
   * Dexie write, then enqueue via queueMutationSafely (which
   * lazy-loads this engine). An app kill — or a chunk-load
   * failure on an offline first visit — between the two left a
   * PENDING record with NO outbox op behind it (stranded local
   * forever; the next edit self-healed upserts, nothing healed
   * a record never edited again), and a delete with no trace
   * (resurrected on the next pull). The only recovery surface
   * was the display-only sync_queue_error record.
   *
   * This sweep re-queues exactly the orphans:
   *  - every PENDING match/team/tournament/ground with no
   *    PENDING/FAILED op for its entity gets its UPSERT queued
   *    (payload-owner/held rules in queueMutation + syncNow
   *    still apply, so foreign records stay held, draft
   *    tournaments stay held);
   *  - a recorded sync_queue_error naming a DELETE_* whose
   *    entity is absent locally gets the delete re-queued, then
   *    the error record is cleared (it has been acted on).
   * Records with an op already queued are untouched (coalescing
   * would handle them anyway, but the sweep must be a no-op in
   * the healthy path). Never throws. Returns ops re-queued.
   */
  static async reconcileOrphanedWrites(
    phase: 'deletes' | 'upserts' | 'all' = 'all',
  ): Promise<number> {
    if (this.isReconcilingOrphans) return 0;
    this.isReconcilingOrphans = true;
    let requeued = 0;
    try {
      const queued = await db.sync_queue
        .where('status')
        .anyOf(['PENDING', 'FAILED'])
        .toArray();
      const covered = new Set(queued.map((op) => op.entityId));
      const tables = [
        { table: db.matches, op: 'UPSERT_MATCH' as const },
        { table: db.teams, op: 'UPSERT_TEAM' as const },
        { table: db.tournaments, op: 'UPSERT_TOURNAMENT' as const },
        { table: db.grounds, op: 'UPSERT_GROUND' as const },
      ];
      for (const { table, op } of phase === 'deletes' ? [] : tables) {
        // toArray+filter, not where('syncStatus'): the grounds
        // table has no syncStatus index and Dexie throws on an
        // unindexed where — which would abort the whole sweep.
        const pendingRecords = (await table.toArray()).filter(
          (r: { syncStatus?: string }) => r.syncStatus === 'PENDING',
        );
        for (const record of pendingRecords as Array<{ id: string }>) {
          if (!record.id || covered.has(record.id)) continue;
          if (await this.queueMutation(op, record, record.id)) {
            requeued++;
            covered.add(record.id);
          }
        }
      }
      // Orphaned delete: the recorded queue failure is the only
      // trace. Re-queue it when the entity is truly gone locally
      // (if it exists again, the PENDING sweep above owns it).
      const errorRecord =
        phase === 'upserts' ? undefined : await db.app_metadata.get('sync_queue_error');
      const failure = errorRecord?.value as
        | { entityId?: string | null; operationType?: string; at?: string }
        | undefined;
      if (
        failure?.entityId &&
        typeof failure.operationType === 'string' &&
        failure.operationType.startsWith('DELETE_') &&
        !covered.has(failure.entityId)
      ) {
        const tableByDelete: Record<string, { get: (id: string) => Promise<unknown> }> = {
          DELETE_MATCH: db.matches,
          DELETE_TEAM: db.teams,
          DELETE_TOURNAMENT: db.tournaments,
          DELETE_GROUND: db.grounds,
        };
        const table = tableByDelete[failure.operationType];
        if (table && !(await table.get(failure.entityId))) {
          const queuedDelete = await this.queueMutation(
            failure.operationType as SyncQueueRecord['operationType'],
            // Intent time = when the delete originally failed to
            // queue, so the stale-delete guard can still stand
            // down against a genuinely newer remote record.
            { id: failure.entityId, deletedAt: failure.at },
            failure.entityId,
          );
          if (queuedDelete) {
            requeued++;
            await db.app_metadata.delete('sync_queue_error');
          }
        }
      }
    } catch {
      // Best effort: reconciliation must never break sync itself.
    } finally {
      this.isReconcilingOrphans = false;
    }
    return requeued;
  }

  /**
   * Adds an operation to the durable outbox queue in IndexedDB.
   * If a pending operation for the same entity exists, it coalesces them safely.
   *
   * Returns true when the op is durably queued, false when the
   * queue write failed (P3-M4) — callers that persist user data
   * must check the result and surface the failure (see
   * recordQueueFailure); ignoring it remains possible for
   * fire-and-forget callers, but is now a deliberate choice.
   */
  static async queueMutation(
    operationType: SyncQueueRecord['operationType'],
    payload: any,
    entityId?: string
  ): Promise<boolean> {
    let resolvedEntityId: string | undefined;
    try {
      resolvedEntityId = entityId || payload?.id || (payload?.matchId as string);
      const provenance = await this.opProvenance();
      // Bug Hunt 8 S1: the new op's owner (payload truth first).
      // Coalesce / opposite-cancel / stale-FAILED cancellation
      // below only ever touch same-owner or guest rows — one
      // account queueing work must never destroy another
      // account's held ops on a shared device.
      const newOwner: string | null =
        typeof payload?.userId === 'string' && payload.userId
          ? payload.userId
          : provenance.userId;
      const sameOwnerOrGuest = (r: SyncQueueRecord): boolean => {
        const owner = this.opOwnerUid(r);
        // Production Readiness 2026-12-16 (B2): a GUEST op
        // (newOwner null) matches only guest rows. The old
        // `!newOwner` arm let guest queueing coalesce into,
        // opposite-cancel, or stale-FAILED-delete a signed-in
        // user's held op and overwrite its provenance to guest.
        // A signed-in op may still claim a guest row (!owner).
        return !owner || owner === newOwner;
      };
      // Bug Hunt 8 S5: deletes carry their intent time so a
      // revived stale delete can stand down against a newer
      // remote record instead of deleting it.
      if (operationType.startsWith('DELETE_') && payload && typeof payload === 'object' && !payload.deletedAt) {
        payload = { ...payload, deletedAt: new Date().toISOString() };
      }

      await db.transaction('rw', db.sync_queue, async () => {
        // Bug Hunt 6 BH6-09: opposite-op cancellation. A DELETE
        // for an entity removes its PENDING/FAILED UPSERT rows
        // (for a match, its SHARING rows too); an UPSERT removes
        // a parked PENDING/FAILED DELETE. Without this, the
        // parked side outlived the user's newer intent and the
        // auto-revive machinery (audit #7) eventually executed
        // it — resurrecting deleted records in Dexie and the
        // cloud, or deleting re-created ones.
        if (resolvedEntityId) {
          const oppositeTypes = OPPOSITE_OP_TYPES[operationType];
          if (oppositeTypes) {
            const victims = await db.sync_queue
              .where('entityId')
              .equals(resolvedEntityId)
              .and(
                (r) =>
                  (r.status === 'PENDING' || r.status === 'FAILED') &&
                  oppositeTypes.includes(r.operationType) &&
                  sameOwnerOrGuest(r),
              )
              .toArray();
            for (const victim of victims) {
              await db.sync_queue.delete(victim.clientOpId);
            }
          }
        }

        // Bug Hunt 8 S2: a newer same-type op supersedes a parked
        // FAILED row for the same entity. Without this the stale
        // FAILED row auto-revived AFTER the newer op drained and
        // overwrote it (sharing re-adding a removed scorer,
        // tournament erasing a recorded result).
        if (resolvedEntityId) {
          const staleFailed = await db.sync_queue
            .where('entityId')
            .equals(resolvedEntityId)
            .and(
              (r) =>
                r.status === 'FAILED' &&
                r.operationType === operationType &&
                sameOwnerOrGuest(r),
            )
            .toArray();
          for (const stale of staleFailed) {
            await db.sync_queue.delete(stale.clientOpId);
          }
        }

        // Coalesce high-frequency UPSERTs on the same entity
        if (
          resolvedEntityId &&
          (operationType === 'UPSERT_MATCH' ||
            operationType === 'UPSERT_MATCH_SHARING' ||
            operationType === 'UPSERT_TEAM' ||
            operationType === 'UPSERT_GROUND' ||
            operationType === 'UPSERT_TOURNAMENT')
        ) {
          const existing = await db.sync_queue
            .where('status')
            .equals('PENDING')
            .and(
              (r) =>
                r.operationType === operationType &&
                r.entityId === resolvedEntityId &&
                sameOwnerOrGuest(r),
            )
            .first();

          if (existing) {
            // Bug hunt 2026-11-26 D-M5: never coalesce INTO an op
            // that sits BEFORE a queued DELETE for the same entity.
            // Sequence delete → re-create (or undo-delete) leaves
            // UPSERT@t1, DELETE@t2 pending; merging the re-created
            // record into the t1 slot would execute it BEFORE the
            // delete, so the cloud copy ends up deleted while the
            // local record is marked SYNCED — a zombie the pull
            // never repairs. With a later DELETE pending, fall
            // through and append a fresh op at the tail instead.
            const laterDelete = await db.sync_queue
              .where('status')
              .equals('PENDING')
              .and(
                (r) =>
                  r.entityId === resolvedEntityId &&
                  r.operationType.startsWith('DELETE_') &&
                  r.createdAt > existing.createdAt
              )
              .first();
            if (!laterDelete) {
            // Bug Hunt 6 BH6-01/02: a coalesced SHARING op must
            // keep the FIRST op's delta base — the newer payload
            // alone only knows the list before ITS change, so
            // executing with the newer base would silently drop
            // the earlier change's adds/removes from the delta
            // the executor applies onto the cloud state.
            const effectivePayload =
              operationType === 'UPSERT_MATCH_SHARING'
                ? this.mergeCoalescedSharingPayload(existing.payload, payload)
                : payload;
            // Update the existing queue entry with latest snapshot payload.
            // P3-L6: do NOT refresh createdAt or reset retryCount
            // here. Refreshing createdAt broke the FIFO ordering
            // guarantee (an edited op jumped the queue), and
            // resetting retryCount meant a chronically failing
            // record that kept being edited never accumulated
            // attempts toward FAILED parking — a partial bypass
            // of the F12-1 parking fix.
            await db.sync_queue.update(existing.clientOpId, {
              payload: effectivePayload,
              // Refresh provenance on coalesce: the op may have
              // been queued as a guest before sign-in.
              ...provenance,
            });
            return;
            }
          }
        }

        const op: SyncQueueRecord = {
          clientOpId: `op_${Date.now()}_${randomIdToken()}`,
          operationType,
          entityId: resolvedEntityId,
          payload,
          status: 'PENDING',
          retryCount: 0,
          createdAt: this.generateMonotonicTimestamp(),
          ...provenance,
        };

        await db.sync_queue.put(op);
      });

      this.lastErrorMessage = null;
      await this.notifyListeners();

      // Trigger debounced synchronization opportunity
      this.scheduleSync(500);
      return true;
    } catch (err) {
      console.error('SyncEngine: Failed to queue mutation in IndexedDB', err);
      // P3-M4: report the failure to the caller (boolean result)
      // instead of swallowing it, and keep the message for the
      // caller's recordQueueFailure() so the durable record
      // carries the real error.
      this.lastQueueFailureMessage = err instanceof Error ? err.message : String(err);
      return false;
    }
  }

  /**
   * Bug Hunt 6 BH6-01/02: merges the delta of a coalesced
   * UPSERT_MATCH_SHARING op. The surviving payload is the
   * NEWER op's snapshot (the latest intent), but its delta
   * base must reach back to the OLDER op's base — the list as
   * it was before the FIRST coalesced change — with the claim
   * flags combined (touched if either touched it; claimOnly
   * only if BOTH were claim-only, since a single list change
   * in the chain makes the merged op a list write). When the
   * older op carries no delta (queued by a pre-BH6 build), the
   * merged op degrades to the legacy snapshot path: the base
   * of the chain is unknowable, and the executor's legacy
   * freshness guard is the protection that remains.
   */
  private static mergeCoalescedSharingPayload(
    existingPayload: any,
    nextPayload: any,
  ): any {
    const existingDelta = existingPayload?.sharingDelta as
      | SharingOpDelta
      | undefined;
    const nextDelta = nextPayload?.sharingDelta as
      | SharingOpDelta
      | undefined;
    if (!nextDelta) return nextPayload;
    if (!existingDelta) {
      const degraded = { ...nextPayload };
      delete degraded.sharingDelta;
      return degraded;
    }
    return {
      ...nextPayload,
      sharingDelta: {
        baseScorerUids: Array.isArray(existingDelta.baseScorerUids)
          ? existingDelta.baseScorerUids
          : [],
        claimTouched: !!existingDelta.claimTouched || !!nextDelta.claimTouched,
        claimOnly: !!existingDelta.claimOnly && !!nextDelta.claimOnly,
      },
    };
  }

  /**
   * Validates if a URL string is a well-formed HTTP/HTTPS URL.
   */
  private static isValidHttpUrl(url?: string): boolean {
    if (!url || typeof url !== 'string' || url.trim() === '') return false;
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }

  /**
   * P3-L5: honest reachability for the Firebase backend.
   *
   * Previously, "Firebase is configured" was reported as
   * "reachable" with no network probe at all, so the UI claimed
   * synced states while the backend had never answered. This
   * performs a real, lightweight, unauthenticated GET against
   * the configured project's Firestore REST base: ANY HTTP
   * response (401/403 included — the service answered) counts
   * as reachable; only a transport failure, a timeout, or a
   * 5xx counts as unreachable. Results are cached for
   * FIREBASE_PROBE_CACHE_MS so frequent callers stay cheap.
   */
  private static async probeFirebaseReachable(timeoutMs: number): Promise<boolean> {
    const now = Date.now();
    if (
      this.firebaseProbeCache &&
      now - this.firebaseProbeCache.at < this.FIREBASE_PROBE_CACHE_MS
    ) {
      this.isServerReachable = this.firebaseProbeCache.reachable;
      return this.firebaseProbeCache.reachable;
    }

    let reachable = false;
    const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
    if (!isPlaceholderOrEmpty(projectId)) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(
          `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)`,
          { method: 'GET', signal: controller.signal }
        );
        reachable = res.status < 500;
      } catch {
        reachable = false;
      } finally {
        clearTimeout(timeoutId);
      }
    }

    this.firebaseProbeCache = { at: now, reachable };
    this.isServerReachable = reachable;
    return reachable;
  }

  /**
   * Checks whether the cloud backend is genuinely reachable (distinguishing network from server availability).
   * 
   * Verifies:
   * 1. Browser offline state (navigator.onLine === false) -> immediately false without network calls
   * 2. Backend configuration -> missing or placeholder URLs return false
   * 3. Network-level transport failures -> fetch rejections/DNS/connection refused return false
   * 4. Request timeout -> AbortController triggers after timeoutMs returning false
   * 5. HTTP response status -> < 500 (2xx, 3xx, 4xx) is reachable; >= 500 (5xx server error/downtime) is unreachable
   */
  static async checkServerReachability(timeoutMs = 4000): Promise<boolean> {
    // 1. Browser offline state: If the device network adapter is disconnected,
    // the backend is definitively unreachable without making any network calls.
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      this.isServerReachable = false;
      return false;
    }

    // 2. Validate backend server configuration
    const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const rawKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const hasValidSupaUrl =
      this.isValidHttpUrl(rawUrl) &&
      !isPlaceholderOrEmpty(rawUrl) &&
      !rawUrl!.includes('your-project');

    // If Supabase backend is configured, probe it
    if (hasValidSupaUrl) {
      // If Supabase anon key is missing/placeholder while Firebase is fully configured,
      // Firebase serves as the active cloud provider — probe IT for
      // real (P3-L5) instead of probing Supabase unauthenticated.
      if (isPlaceholderOrEmpty(rawKey) && checkFirebaseConfigured()) {
        return this.probeFirebaseReachable(timeoutMs);
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const probeUrl = `${rawUrl!.replace(/\/+$/, '')}/auth/v1/health`;
        const headers: Record<string, string> = {};
        if (rawKey && !isPlaceholderOrEmpty(rawKey)) {
          headers['apikey'] = rawKey;
          headers['Authorization'] = `Bearer ${rawKey}`;
        }

        const res = await fetch(probeUrl, {
          method: 'GET',
          headers,
          signal: controller.signal,
        });

        this.isServerReachable = res.status < 500;
        return this.isServerReachable;
      } catch {
        // If the Supabase probe failed, fall back to a REAL probe
        // of the Firebase backend when it is configured (P3-L5) —
        // configuration alone no longer counts as reachability.
        if (checkFirebaseConfigured()) {
          return this.probeFirebaseReachable(timeoutMs);
        }
        this.isServerReachable = false;
        return false;
      } finally {
        clearTimeout(timeoutId);
      }
    }

    // If Supabase is not configured, probe the Firebase backend
    // for real when it is configured (P3-L5).
    if (checkFirebaseConfigured()) {
      return this.probeFirebaseReachable(timeoutMs);
    }

    this.isServerReachable = false;
    return false;
  }

  /**
   * Main synchronization routine:
   * 1. Validates server availability & auth session
   * 2. Processes pending queue items in FIFO order with batching & acknowledgment
   * 3. Pulls remote updates with non-destructive conflict branching
   * 4. Updates reactive state without disrupting active match or forcing reloads
   */
  static async syncNow(): Promise<void> {
    if (this.isSyncing || typeof navigator === 'undefined' || !navigator.onLine) {
      // Bug Hunt 8 S7: remember the lost trigger; the running
      // attempt's finally reschedules instead of waiting for
      // the heartbeat.
      if (this.isSyncing) this.syncRequestedWhileSyncing = true;
      this.notifyListeners();
      return;
    }

    this.isSyncing = true;
    this.lastErrorMessage = null;
    await this.notifyListeners();

    // Bug Hunt 7 (2026-12-08) watchdog: if any await in this
    // attempt never settles (a hung auth/session/Firestore promise
    // — the silent-stall class behind the 2026-12-07 live outage),
    // the latch would otherwise stay set for the whole session and
    // every later trigger would no-op at the guard above. Release
    // the latch after the bound and schedule the ordinary retry;
    // the attempt's own finally is generation-guarded so a
    // late-settling attempt cannot clobber a newer one.
    const attempt = ++this.syncAttemptSeq;
    const watchdog = setTimeout(() => {
      if (this.syncAttemptSeq === attempt && this.isSyncing) {
        this.isSyncing = false;
        this.lastErrorMessage = 'Sync timed out — will retry automatically.';
        void this.notifyListeners();
        this.scheduleRetry();
      }
    }, this.syncWatchdogMs);

    try {
      // 1. Reachability Check
      const reachable = await this.checkServerReachability();
      if (!reachable) {
        throw new Error('Backend server is currently unreachable.');
      }

      // 2. Auth Session Check & Cryptographic Identity Verification
      const session = await this.getAuthenticatedSession();

      // If user identity is unverified, cloud synchronization is safely deferred;
      // offline mode remains 100% functional and records remain safely queued in IndexedDB.
      if (!session || !session.uid || !session.token) {
        if (this.syncAttemptSeq === attempt) this.isSyncing = false;
        await this.notifyListeners();
        return;
      }

      // Wave Y1 (audit #7): revive eligible parked FAILED ops so
      // the triggers that call syncNow (online, startup,
      // visibility, heartbeat) also heal old failures instead of
      // only ever draining PENDING work. Budgeted per op — see
      // autoReviveFailedOps.
      await this.autoReviveFailedOps(session.uid);

      // Offline Phase 2: orphaned deletes re-queue BEFORE the
      // pull, or the pull resurrects the deleted record and the
      // delete intent is lost. (Upserts sweep after the pull —
      // see below.)
      await this.reconcileOrphanedWrites('deletes');

      // 3. Process Pending Queue in FIFO order
      const pendingOps = await db.sync_queue
        .where('status')
        .equals('PENDING')
        .sortBy('createdAt');

      let failedThisRun = 0;
      for (const op of pendingOps) {
        // P3-H1: never execute one user's queued work under a
        // different user's session — the writes would be stamped
        // with the current uid and land in the wrong account.
        // Ops stamped with a non-null provenance uid that differs
        // from the session uid are held: left PENDING, no attempt
        // consumed, counted in the snapshot's heldCount, and they
        // drain when their owner signs in. Guest ops (userId
        // null) and legacy ops without provenance execute as
        // before.
        // Bug Hunt 8 S1: payload owner is the truth (a guest-
        // provenance op carrying another account's record is
        // held, never executed/re-stamped under this session).
        const gateOwner = this.opOwnerUid(op);
        if (this.isHeldForSession(op, session.uid)) {
          // Correct stale provenance to the payload owner so
          // every surface agrees whose op this is.
          if (gateOwner && op.userId !== gateOwner) {
            await db.sync_queue.update(op.clientOpId, { userId: gateOwner });
          }
          continue;
        }

        // P3-L7: a tournament UPSERT with fewer than 2 teams can
        // never pass Firestore rules validation (isValidTournament
        // requires teams.size() >= 2), so executing it only burns
        // attempts toward a guaranteed FAILED parking. Hold draft
        // tournaments as local-only — left PENDING, no attempt
        // consumed — until the record becomes valid.
        if (op.operationType === 'UPSERT_TOURNAMENT') {
          const teams = (op.payload as Tournament | undefined)?.teams;
          if (!Array.isArray(teams) || teams.length < 2) {
            continue;
          }
        }

        // Phase 3.1a: a match-sharing op writes the sharing
        // fields to Firestore, whose rules are the enforcement
        // point — under a Supabase-only session there is no
        // Firebase user for the rules to admit, so executing
        // would only burn attempts toward FAILED parking. Hold
        // it (no attempt consumed) until a Firebase session of
        // the same user runs a sync, exactly like the draft-
        // tournament hold above.
        if (op.operationType === 'UPSERT_MATCH_SHARING' && session.provider !== 'firebase') {
          continue;
        }

        try {
          // Correctness audit finding 1 (2026-11-11): capture the
          // payload signature BEFORE executing. While this op is
          // in flight (a Firestore setDoc can take seconds on a
          // slow connection), the user keeps scoring: saveMatch ->
          // queueMutation COALESCES the newer scorecard into this
          // same PENDING row. The execution below uploads the
          // snapshot it captured at loop start, so acknowledging
          // unconditionally would delete the row that now carries
          // the newer, never-uploaded payload — and stamping the
          // record SYNCED would hide the loss permanently.
          const payloadSignatureBefore = this.payloadSignature(op);

          await this.executeRemoteOperation(op, session);

          // Acknowledgment received from server -> delete the
          // outbox row ONLY if it still holds exactly the payload
          // that was uploaded. A changed (coalesced) row stays
          // PENDING and drains on the next run; a missing row
          // needs no acknowledgment at all.
          const currentOp = await db.sync_queue.get(op.clientOpId);
          if (!currentOp || this.payloadSignature(currentOp) !== payloadSignatureBefore) {
            continue;
          }
          await db.sync_queue.delete(op.clientOpId);

          // Mark corresponding entity as SYNCED locally if
          // applicable — guarded by stampEntitySynced so a record
          // that moved on mid-flight is not falsely stamped.
          await this.stampEntitySynced(op);
        } catch (opErr: any) {
          console.warn(`SyncEngine: Operation ${op.clientOpId} failed`, opErr);

          // Foreign-owner denial (2026-12-08): Firestore denied
          // the write because the payload belongs to a different
          // sign-in than the current session (a match created
          // under another account on this device). Retrying under
          // this session can NEVER succeed — the rules deny it by
          // design — so instead of burning attempts toward a
          // FAILED parking that misreports the whole sync state,
          // stamp the op with its true owner and leave it PENDING:
          // the P3-H1 gate holds it here and it drains
          // automatically when its owner signs in.
          if ((opErr as { code?: unknown })?.code === 'permission-denied') {
            const ownerUid = this.opOwnerUid(op);
            if (ownerUid && ownerUid !== session.uid) {
              await db.sync_queue.update(op.clientOpId, {
                userId: ownerUid,
                errorMessage: undefined,
                errorCode: undefined,
              });
              continue;
            }
          }

          // Rate limit check (HTTP 429)
          if (opErr?.status === 429) {
            const retryAfterSec = parseInt(opErr?.headers?.get?.('Retry-After') || '5', 10);
            // P3-L4: hand the server's Retry-After to
            // scheduleRetry() instead of announcing it in the
            // message and then ignoring it for a local guess.
            this.pendingRetryAfterMs =
              Number.isFinite(retryAfterSec) && retryAfterSec > 0
                ? retryAfterSec * 1000
                : null;
            throw new Error(`Rate limited by server. Retrying after ${retryAfterSec}s.`);
          }

          op.retryCount++;
          const exhausted = op.retryCount >= MAX_SYNC_OP_ATTEMPTS;
          const errorCode =
            typeof (opErr as { code?: unknown })?.code === 'string'
              ? ((opErr as { code: string }).code as string)
              : undefined;
          await db.sync_queue.update(op.clientOpId, {
            retryCount: op.retryCount,
            lastAttemptAt: new Date().toISOString(),
            errorMessage: opErr?.message || 'Remote persistence error',
            errorCode,
            // Bug Hunt 8 S4: remember which sign-in was denied.
            ...(errorCode === 'permission-denied'
              ? { parkedUnderUid: session.uid }
              : {}),
            ...(exhausted ? { status: 'FAILED' as const } : {}),
          });

          if (exhausted) {
            // Permission-denied park (2026-12-15): an unprovable-
            // ownership denial parks calm in the held lane — it
            // must not paint the whole sync state red.
            if (
              this.isPermissionDeniedPark({
                ...op,
                errorCode,
                errorMessage: opErr?.message,
              })
            ) {
              continue;
            }
            // A permanently failing operation must not block the queue
            // forever (F12-1): park it as FAILED — the record is kept
            // with its error, surfaced in the UI, and revivable via
            // retryFailed() — and let the operations behind it proceed.
            failedThisRun++;
            console.warn(
              `SyncEngine: Operation ${op.clientOpId} marked FAILED after ${op.retryCount} attempts; continuing with the next operation`,
              opErr,
            );
            continue;
          }

          // Break loop on non-recoverable or network error to avoid out-of-order execution
          throw opErr;
        }
      }

      // 4. Bi-directional Remote Pull & Non-Destructive Conflict Resolution
      await this.pullRemoteChanges(session);

      // Offline Phase 2: orphan sweep AFTER the pull, never
      // before it. A PENDING record with no op may be an older
      // local copy facing a newer remote — pull protection must
      // branch it first (P3-H3); sweeping before the pull would
      // push the stale copy over the newer remote. Whatever is
      // still PENDING and op-less after the pull is a genuine
      // stranded write: queue it and drain on the next pass.
      const requeuedOrphans = await this.reconcileOrphanedWrites('upserts');
      if (requeuedOrphans > 0) this.scheduleSync(300);

      // Successful sync completion
      this.retryAttempt = 0;
      this.lastSyncedAt = new Date();
      this.lastErrorMessage = failedThisRun > 0
        ? `${failedThisRun} operation(s) could not be synced and were parked as failed.`
        : null;
      if (this.retryTimer) {
        clearTimeout(this.retryTimer);
        this.retryTimer = null;
      }

      // Prune old synced queue entries to conserve storage quota
      await this.pruneCompletedQueue();
    } catch (err: any) {
      console.warn('SyncEngine: Synchronization attempt encountered error', err);
      this.lastErrorMessage = err?.message || 'Synchronization paused';
      this.scheduleRetry();
    } finally {
      clearTimeout(watchdog);
      if (this.syncAttemptSeq === attempt) this.isSyncing = false;
      await this.notifyListeners();
      // Bug Hunt 8 S7: work queued (or a trigger received) while
      // this attempt ran drains now, not at the heartbeat.
      if (this.syncRequestedWhileSyncing && this.syncAttemptSeq === attempt) {
        this.syncRequestedWhileSyncing = false;
        this.scheduleSync(300);
      }
    }
  }

  /**
   * Revives operations parked as FAILED (see MAX_SYNC_OP_ATTEMPTS):
   * resets them to PENDING with a fresh attempt budget and kicks a
   * sync. The records are never deleted by parking, so no user data
   * is lost while an operation waits for a fix or a manual retry.
   */
  static async retryFailed(): Promise<void> {
    try {
      const allFailed = await db.sync_queue.where('status').equals('FAILED').toArray();
      // Bug Hunt 8 S6/S4: manual retry is scoped to the current
      // account (+ guest rows + permission parks, whose owner is
      // unprovable and which this button exists to revive). It
      // must never reset another account's parked ops.
      let currentUid: string | null = null;
      try {
        currentUid = auth?.currentUser?.uid ?? null;
      } catch {
        currentUid = null;
      }
      const failed = allFailed.filter((op) => {
        if (this.isPermissionDeniedPark(op)) return true;
        const owner = this.opOwnerUid(op);
        return !owner || !currentUid || owner === currentUid;
      });
      for (const op of failed) {
        await db.sync_queue.update(op.clientOpId, {
          status: 'PENDING',
          retryCount: 0,
          errorMessage: undefined,
          errorCode: undefined,
          // Wave Y1: a manual retry also resets the automatic
          // revival budget — the user has (presumably) fixed the
          // cause, so the op deserves a fresh window.
          autoReviveAts: [],
        });
      }
      if (failed.length > 0) {
        await this.notifyListeners();
        this.scheduleSync(10);
      }
    } catch {
      // Non-critical: the next scheduled sync still reports the state
    }
  }

  /**
   * Wave Y1 (audit #7): automatic, budgeted revival of parked
   * FAILED ops, called by syncNow once a session exists. An op is
   * eligible when its last attempt is at least
   * AUTO_REVIVE_MIN_AGE_MS old and it has been auto-revived fewer
   * than MAX_AUTO_REVIVES_PER_WINDOW times inside the rolling
   * AUTO_REVIVE_WINDOW_MS window. Ops stamped with another user's
   * provenance are skipped (P3-H1: they execute only under their
   * owner's session; reviving them here would burn their budget
   * while they can only sit held). Revived ops return to PENDING
   * with a fresh attempt budget and drain in the same syncNow run.
   * Returns how many ops were revived. Never throws.
   */
  static async autoReviveFailedOps(
    currentUid?: string | null,
    now: number = Date.now(),
  ): Promise<number> {
    // Bug Hunt 6 BH6-48: fail CLOSED on a missing uid. The
    // per-op provenance guard below used to disable itself
    // when currentUid was null (`op.userId && currentUid &&
    // ...`), so a caller without a session revived EVERY
    // user's parked ops — which would then execute (and burn
    // their budgets / write) under whoever signed in next.
    // Revival is a per-user healing step; no uid, no revival.
    if (!currentUid) return 0;
    try {
      const failed = await db.sync_queue.where('status').equals('FAILED').toArray();
      let revived = 0;
      for (const op of failed) {
        // Bug Hunt 6 BH6-09 (defence in depth): a FAILED op
        // whose entity has a DELETE queued AFTER it is
        // superseded — drop the row instead of reviving it, so
        // a parked upsert can never resurrect a deleted record
        // (and a parked delete never deletes a re-created one:
        // a later DELETE row supersedes an earlier FAILED one
        // the same way). queueMutation now cancels opposite
        // ops at queue time; this covers rows queued before
        // that fix and any path that bypassed it.
        if (op.entityId) {
          const oppositeTypes = OPPOSITE_OP_TYPES[op.operationType] ?? [];
          const deleteTypes = oppositeTypes.filter((t) =>
            t.startsWith('DELETE_'),
          );
          if (
            op.operationType.startsWith('DELETE_') &&
            !deleteTypes.includes(op.operationType)
          ) {
            deleteTypes.push(op.operationType);
          }
          if (deleteTypes.length > 0) {
            const superseding = await db.sync_queue
              .where('entityId')
              .equals(op.entityId)
              .and(
                (r) =>
                  r.clientOpId !== op.clientOpId &&
                  (r.status === 'PENDING' || r.status === 'FAILED') &&
                  deleteTypes.includes(r.operationType) &&
                  r.createdAt > op.createdAt,
              )
              .first();
            if (superseding) {
              await db.sync_queue.delete(op.clientOpId);
              continue;
            }
          }
        }
        // Foreign-owner diagnosis (2026-12-08): correct a stale
        // provenance stamp from the payload before the ownership
        // checks below. An op enqueued under one sign-in (or as a
        // guest) can carry a payload owned by another — the
        // payload's uid is the ownership truth the Firestore
        // rules enforce. Correcting the stamp (status untouched)
        // lets the P3-H1 machinery treat the op as its owner's:
        // skipped under other sessions, revivable under its
        // owner's, and counted as held rather than failed.
        const payloadOwner = (op.payload as { userId?: unknown } | null)?.userId;
        if (typeof payloadOwner === 'string' && payloadOwner && payloadOwner !== op.userId) {
          await db.sync_queue.update(op.clientOpId, { userId: payloadOwner });
          op.userId = payloadOwner;
        }
        if (op.userId && currentUid && op.userId !== currentUid) {
          continue;
        }
        // Bug Hunt 8 S2 (revival side): a newer same-type
        // PENDING op for this entity supersedes the parked row.
        if (op.entityId) {
          const newerSameType = await db.sync_queue
            .where('entityId')
            .equals(op.entityId)
            .and(
              (r) =>
                r.clientOpId !== op.clientOpId &&
                r.status === 'PENDING' &&
                r.operationType === op.operationType &&
                r.createdAt > op.createdAt,
            )
            .first();
          if (newerSameType) {
            await db.sync_queue.delete(op.clientOpId);
            continue;
          }
        }
        // Permission-denied park (2026-12-15): never auto-revive
        // an unprovable-ownership denial into another deny cycle
        // under this session — it stays parked calm (held lane)
        // until the manual retry or the owning sign-in.
        // Bug Hunt 8 S4: a DIFFERENT sign-in than the one that
        // was denied may be the owner — revive once for it.
        // Legacy parks without the stamp stay manual-retry only.
        if (this.isPermissionDeniedPark(op)) {
          if (!op.parkedUnderUid || op.parkedUnderUid === currentUid) {
            continue;
          }
        }
        // Only ops the engine itself parked are eligible: the
        // parking path always stamps lastAttemptAt, so a FAILED
        // row without one was not produced by the retry
        // machinery (legacy or hand-seeded state) — leave it
        // for the manual retry rather than guessing its age.
        // This also preserves the P3-M3 pull protection: a
        // parked op must still BE parked when the pull runs.
        const lastAttemptMs = op.lastAttemptAt ? Date.parse(op.lastAttemptAt) : NaN;
        if (!Number.isFinite(lastAttemptMs)) {
          continue;
        }
        if (now - lastAttemptMs < AUTO_REVIVE_MIN_AGE_MS) {
          continue;
        }
        const recentRevivals = (op.autoReviveAts ?? []).filter((stamp) => {
          const ms = Date.parse(stamp);
          return Number.isFinite(ms) && now - ms < AUTO_REVIVE_WINDOW_MS;
        });
        if (recentRevivals.length >= MAX_AUTO_REVIVES_PER_WINDOW) {
          continue;
        }
        await db.sync_queue.update(op.clientOpId, {
          status: 'PENDING',
          retryCount: 0,
          errorMessage: undefined,
          errorCode: undefined,
          autoReviveAts: [...recentRevivals, new Date(now).toISOString()],
        });
        revived++;
      }
      if (revived > 0) {
        console.info(
          `SyncEngine: auto-revived ${revived} parked FAILED operation(s) (audit #7 budget: ${MAX_AUTO_REVIVES_PER_WINDOW} per 24 h per op)`,
        );
      }
      return revived;
    } catch {
      // Non-critical: parking state is unchanged and the manual
      // Profile retry remains available.
      return 0;
    }
  }

  /**
   * Resolves a cryptographically verified authenticated session across Firebase and Supabase.
   * If Firebase Auth is signed in, retrieves its signed JWT ID token.
   * If native Supabase session is signed in, retrieves its access token.
   * Strictly returns null if identity cannot be verified (e.g. guest or offline unauthenticated).
   */
  static async getAuthenticatedSession(): Promise<AuthenticatedSession | null> {
    try {
      // 1. Firebase Auth session verification
      if (auth?.currentUser) {
        const user = auth.currentUser;
        if (user.uid) {
          const token = await user.getIdToken().catch(() => null);
          if (token) {
            setSupabaseAuthToken(token);
            return {
              provider: 'firebase',
              uid: user.uid,
              token,
            };
          }
        }
      }

      // 2. Supabase native Auth session verification
      const { data: sessionData } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
      if (sessionData?.session?.user?.id && sessionData?.session?.access_token) {
        setSupabaseAuthToken(sessionData.session.access_token);
        return {
          provider: 'supabase',
          uid: sessionData.session.user.id,
          token: sessionData.session.access_token,
        };
      }
    } catch {
      // Offline fallback
    }
    return null;
  }

  /**
   * Resolves the authoritative authenticated user UID across Firebase and Supabase sessions.
   * Retained for backward compatibility with callers expecting a string UID or null.
   */
  static async getAuthenticatedUserId(): Promise<string | null> {
    const session = await this.getAuthenticatedSession();
    return session?.uid ?? null;
  }

  /**
   * Cheap identity for an op's payload, used by the in-flight
   * coalesce guard in syncNow (correctness audit finding 1):
   * two signatures are equal only when the payloads are deeply
   * equal, so any mid-flight coalesce — which replaces the
   * stored payload wholesale — is detected. Payloads are plain
   * JSON-shaped data by construction (scorecards, teams,
   * tournaments, grounds, delete stubs).
   */
  private static payloadSignature(op: SyncQueueRecord): string {
    try {
      return JSON.stringify(op.payload ?? null) ?? 'null';
    } catch {
      return `unserializable:${(op.payload as { updatedAt?: string } | undefined)?.updatedAt ?? ''}`;
    }
  }

  /**
   * Stamps the local entity behind a successfully executed
   * UPSERT as SYNCED — but only when the local record still IS
   * the uploaded payload (correctness audit finding 1). If the
   * record's updatedAt moved past the payload's while the
   * upload was in flight, a newer local save exists whose own
   * op owns the record's sync state; stamping here would mark
   * unsynced work as synced. When either side lacks an
   * updatedAt the op-row guard in syncNow has already vouched
   * for the payload, so the stamp proceeds.
   */
  private static async stampEntitySynced(op: SyncQueueRecord): Promise<void> {
    if (!op.entityId) return;
    const payloadUpdatedAt = (op.payload as { updatedAt?: string } | undefined)?.updatedAt;
    const stillMatchesUpload = (recordUpdatedAt?: string): boolean =>
      !payloadUpdatedAt || !recordUpdatedAt || recordUpdatedAt === payloadUpdatedAt;
    try {
      if (op.operationType === 'UPSERT_MATCH' || op.operationType === 'UPSERT_MATCH_SHARING') {
        const local = await db.matches.get(op.entityId);
        if (local && stillMatchesUpload(local.updatedAt)) {
          await db.matches.update(op.entityId, {
            syncStatus: 'SYNCED',
            lastSyncedAt: new Date().toISOString(),
          });
        }
      } else if (op.operationType === 'UPSERT_GROUND') {
        const local = await db.grounds.get(op.entityId);
        if (local && stillMatchesUpload(local.updatedAt)) {
          await db.grounds.update(op.entityId, {
            syncStatus: 'SYNCED',
          });
        }
      } else if (op.operationType === 'UPSERT_TEAM') {
        const local = await db.teams.get(op.entityId);
        if (local && stillMatchesUpload(local.updatedAt)) {
          await db.teams.update(op.entityId, {
            syncStatus: 'SYNCED',
          });
        }
      } else if (op.operationType === 'UPSERT_TOURNAMENT') {
        const local = await db.tournaments.get(op.entityId);
        if (local && stillMatchesUpload(local.updatedAt)) {
          await db.tournaments.update(op.entityId, {
            syncStatus: 'SYNCED',
          });
        }
      }
    } catch {
      // Stamping is bookkeeping; never fail the sync run for it.
    }
  }

  /**
   * Wave Y2: uploads a match's planned event chunks to
   * matches/{id}/eventChunks, uploading only what changed.
   *
   * The plan (eventChunks.ts planEventChunkWrites) splits the
   * local log into chunk documents; each document's checksum
   * is compared with the checksums this device last synced
   * (Dexie sync_meta). Differing documents are (re)written.
   * The stored checksums are updated ONLY after every write
   * lands, so a failure mid-way leaves the meta stale and the
   * next attempt redoes exactly the unfinished documents —
   * chunk writes are idempotent (same id, same content), so a
   * redo is harmless. sync_meta keeps this checksum-skip role.
   *
   * Bug Hunt 6 BH6-12: emptied ranges are reconciled against
   * the CLOUD, not against sync_meta. The meta-driven deletion
   * only ever removed ranges THIS device had previously synced,
   * so a second/fresh device (empty meta — the multi-scorer
   * hand-off shape) could never delete a range it emptied: the
   * cloud chunk survived and every pull resurrected the undone
   * events, permanently. After the writes, the subcollection
   * is listed and every cloud document the new local plan does
   * not produce is deleted. (Deleting an id the list raced is
   * a no-op in Firestore.)
   *
   * An EMPTY plan skips chunk sync entirely: the gather in
   * UPSERT_MATCH is best-effort, and an empty result means
   * "no log available here" — never a licence to delete the
   * cloud's chunks. (A real log always carries MATCH_CREATED,
   * even after every ball is undone.)
   */
  private static async pushEventChunks(
    matchId: string,
    plan: PlannedEventChunk[],
  ): Promise<void> {
    if (!Array.isArray(plan) || plan.length === 0) return;
    let stored: Record<string, string> = {};
    try {
      const meta = await db.sync_meta.get(matchId);
      if (meta && meta.chunkChecksums && typeof meta.chunkChecksums === 'object') {
        stored = meta.chunkChecksums;
      }
    } catch {
      // Unreadable meta = "never synced from this device":
      // upload everything. Safe direction.
    }

    const { collection, getDocs, doc, setDoc, deleteDoc } = await import(
      'firebase/firestore'
    );
    const { firestore } = await import('../auth/firebase');

    const nextChecksums: Record<string, string> = {};
    for (const planned of plan) {
      nextChecksums[planned.docId] = planned.checksum;
      if (stored[planned.docId] === planned.checksum) continue;
      await setDoc(
        doc(firestore, 'matches', matchId, 'eventChunks', planned.docId),
        stripUndefinedForFirestore({
          fromVersion: planned.fromVersion,
          toVersion: planned.toVersion,
          events: planned.events,
          checksum: planned.checksum,
          updatedAtMs: Date.now(),
        }),
      );
    }
    // BH6-12: delete every cloud chunk document the new local
    // plan does not produce (their events were undone/emptied
    // on SOME device — possibly one that never synced them),
    // or reassembly would resurrect the events.
    const cloudSnap = await getDocs(
      collection(firestore, 'matches', matchId, 'eventChunks'),
    );
    for (const cloudDoc of cloudSnap?.docs ?? []) {
      if (!(cloudDoc.id in nextChecksums)) {
        await deleteDoc(
          doc(firestore, 'matches', matchId, 'eventChunks', cloudDoc.id),
        );
      }
    }

    try {
      await db.sync_meta.put({
        matchId,
        chunkChecksums: nextChecksums,
        updatedAt: new Date().toISOString(),
      });
    } catch {
      // Bookkeeping only: a lost meta write costs one full
      // chunk re-upload next cycle, never correctness.
    }
  }

  /**
   * Wave Y2: reads and reassembles a match's eventChunks from
   * Firestore. Bug Hunt 6 BH6-13 made the result tri-state:
   *
   *  - 'none': no usable chunk documents (a pre-Y2 match) or
   *    the read failed — callers dual-read: the document's
   *    embedded events are the fallback.
   *  - 'incomplete': chunk documents exist but the set is not
   *    complete (a gap, or a count mismatch against the light
   *    document's EVENT_CHUNK_COUNT_KEY stamp) — the classic
   *    mid-push window. Callers must behave as if NO cloud
   *    events are available: install nothing, delete nothing.
   *    Falling back to the embedded copy would be wrong too —
   *    a document carrying chunks is mid-migration or newer,
   *    and its embedded copy (if any) is the stale one.
   *  - 'complete': the set is authoritative (chunkSetIsAuthoritative)
   *    and `events` is the reassembled log.
   */
  private static async fetchEventChunks(
    matchId: string,
    expectedChunkCount?: number,
  ): Promise<
    | { state: 'none' }
    | { state: 'incomplete' }
    | { state: 'complete'; events: unknown[] }
  > {
    try {
      const { collection, getDocs } = await import('firebase/firestore');
      const { firestore } = await import('../auth/firebase');
      const snap = await getDocs(
        collection(firestore, 'matches', matchId, 'eventChunks'),
      );
      const docs = (snap?.docs ?? []).map((d: any) => {
        try {
          return d.data() as Record<string, unknown>;
        } catch {
          return null;
        }
      });
      const usable = docs.filter(
        (doc) =>
          !!doc &&
          typeof doc.fromVersion === 'number' &&
          Number.isFinite(doc.fromVersion) &&
          Array.isArray(doc.events),
      );
      if (usable.length === 0) return { state: 'none' };
      if (!chunkSetIsAuthoritative(docs, expectedChunkCount)) {
        return { state: 'incomplete' };
      }
      const assembled = assembleEventChunks(docs);
      return assembled.length > 0
        ? { state: 'complete', events: assembled }
        : { state: 'none' };
    } catch {
      return { state: 'none' };
    }
  }

  /**
   * Wave Y2 dual-read for a Firestore match document: the
   * event list a pull (or the invite-join pull-in) should
   * install locally. Event chunks win when they exist AND are
   * complete (BH6-13); the document's embedded events serve
   * pre-Y2 documents. When chunks win, the scorecard's own
   * embedded copy (present only on a not-yet-migrated document)
   * is REMOVED from the passed scorecard, so the local record
   * never carries a stale log that a later upsert would mistake
   * for the current one (the UPSERT gather prefers an embedded
   * list over Dexie). When the chunk set is present but
   * INCOMPLETE, this returns undefined — no cloud events are
   * available this pull, and the caller's local log must be
   * left exactly as it is.
   * Returns undefined when neither source has events.
   *
   * The BH6-13 chunk-count stamp is a wire-only field: it is
   * read from the cloud document here and then stripped from
   * every object the caller might install locally, so the
   * local Dexie record stays clean.
   */
  static async resolveCloudMatchEvents(
    matchId: string,
    data: Record<string, unknown>,
    scorecard?: unknown,
  ): Promise<unknown[] | undefined> {
    const rawStamp =
      (data?.scorecard_data as Record<string, unknown> | undefined)?.[
        EVENT_CHUNK_COUNT_KEY
      ] ??
      (scorecard as Record<string, unknown> | undefined)?.[
        EVENT_CHUNK_COUNT_KEY
      ];
    const expectedChunkCount =
      typeof rawStamp === 'number' && Number.isFinite(rawStamp) && rawStamp >= 0
        ? rawStamp
        : undefined;
    // Strip the wire-only stamp wherever it rode in.
    if (data && typeof data === 'object') {
      delete (data as Record<string, unknown>)[EVENT_CHUNK_COUNT_KEY];
      if (data.scorecard_data && typeof data.scorecard_data === 'object') {
        delete (data.scorecard_data as Record<string, unknown>)[
          EVENT_CHUNK_COUNT_KEY
        ];
      }
    }
    if (scorecard && typeof scorecard === 'object') {
      delete (scorecard as Record<string, unknown>)[EVENT_CHUNK_COUNT_KEY];
    }

    const fetched = await this.fetchEventChunks(matchId, expectedChunkCount);
    if (fetched.state === 'complete') {
      if (scorecard && typeof scorecard === 'object') {
        delete (scorecard as { events?: unknown }).events;
      }
      if (data && typeof data.scorecard_data === 'object' && data.scorecard_data !== null) {
        delete (data.scorecard_data as { events?: unknown }).events;
      }
      return fetched.events;
    }
    if (fetched.state === 'incomplete') {
      return undefined;
    }
    return scorecardEvents(data?.scorecard_data) || scorecardEvents(scorecard);
  }

  /**
   * Bug Hunt 6 BH6-10: true when a remote document's updatedAt
   * stamp is strictly NEWER than the queued payload's. The
   * push paths used to upsert unconditionally, and syncNow
   * pushes BEFORE it pulls — so an offline device reconnecting
   * with an older edit overwrote the newer synced edit on both
   * backends before the pull's conflict branching ever ran.
   * With the guard, the stale write stands down (the op is
   * acked as executed) and the pull phase of the same syncNow
   * converges the record. Any missing/unparseable stamp reads
   * as "not newer": the guard may only veto a write it can
   * prove is stale.
   */
  private static isRemoteStampNewer(
    remoteStamp: unknown,
    payloadStamp: unknown,
  ): boolean {
    const remoteMs =
      typeof remoteStamp === 'string' ? Date.parse(remoteStamp) : NaN;
    const payloadMs =
      typeof payloadStamp === 'string' ? Date.parse(payloadStamp) : NaN;
    return (
      Number.isFinite(remoteMs) &&
      Number.isFinite(payloadMs) &&
      remoteMs > payloadMs
    );
  }

  /**
   * Bug Hunt 6 BH6-10: reads a Firestore document's updatedAt
   * and reports whether it is newer than the payload's stamp
   * (see isRemoteStampNewer). Any failure — missing document,
   * unreadable remote — reports false: the guard never blocks
   * a write it cannot prove stale.
   */
  private static async remoteDocIsNewer(
    firestore: unknown,
    segments: string[],
    payloadStamp: unknown,
  ): Promise<boolean> {
    try {
      const { doc, getDoc } = await import('firebase/firestore');
      const snap = await getDoc(doc(firestore as any, ...segments));
      if (!snap.exists()) return false;
      const data = snap.data() as Record<string, any> | undefined;
      return this.isRemoteStampNewer(data?.updatedAt, payloadStamp);
    } catch {
      return false;
    }
  }

  /**
   * Executes an individual mutation against the backend database with authenticated user ownership.
   */
  /** Bug Hunt 8 S5: true when a delete must stand down — the
   * remote record was updated AFTER the delete was queued
   * (deletedAt), so executing would erase newer work. Legacy
   * delete payloads without deletedAt keep the old behaviour. */
  private static async deleteSupersededByRemote(
    op: SyncQueueRecord,
    collectionName: string,
    id: string,
  ): Promise<boolean> {
    const deletedAt = (op.payload as { deletedAt?: unknown } | null)?.deletedAt;
    if (typeof deletedAt !== 'string' || !deletedAt) return false;
    try {
      const { firestore } = await import('../auth/firebase');
      return await this.remoteDocIsNewer(firestore, [collectionName, id], deletedAt);
    } catch {
      return false;
    }
  }

  private static async executeRemoteOperation(op: SyncQueueRecord, session: AuthenticatedSession): Promise<void> {
    const supaClient = getSupabaseClient(session.token);
    const userId = session.uid;

    // Production Readiness 2026-12-16 (B4): fail closed when the
    // op cannot write ANYWHERE. Each case below used to no-op
    // and be acked as synced: an unknown operation type, a
    // delete/upsert with no id, a sharing op with no id or no
    // Firebase, and a session whose authoritative backend is
    // unconfigured (Firebase session with Firebase unconfigured
    // acked on the Supabase mirror alone; Supabase session with
    // a placeholder URL wrote nothing at all). Throwing parks
    // the op visibly instead of losing the write silently.
    // Deliberate stand-downs inside the cases (LWW-stale,
    // delete-superseded, sharing already reflected, BH6-36
    // non-owner drop) still return normally.
    const KNOWN_OPS: readonly string[] = [
      'UPSERT_MATCH', 'UPSERT_MATCH_SHARING', 'DELETE_MATCH',
      'UPSERT_TEAM', 'DELETE_TEAM',
      'UPSERT_TOURNAMENT', 'DELETE_TOURNAMENT',
      'UPSERT_GROUND', 'DELETE_GROUND',
    ];
    if (!KNOWN_OPS.includes(op.operationType)) {
      throw new Error(`SyncEngine: unknown operation type ${String(op.operationType)}`);
    }
    const opEntityId =
      (op.payload as { id?: unknown } | null)?.id || op.entityId;
    if (typeof opEntityId !== 'string' || opEntityId === '') {
      throw new Error(
        `SyncEngine: ${op.operationType} op ${op.clientOpId} carries no entity id`,
      );
    }
    const supabaseConfigured = !isPlaceholderOrEmpty(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
    );
    if (op.operationType === 'UPSERT_MATCH_SHARING') {
      if (!checkFirebaseConfigured()) {
        throw new Error(
          'SyncEngine: sharing op cannot execute — Firebase is not configured',
        );
      }
    } else if (session.provider === 'firebase' && !checkFirebaseConfigured()) {
      throw new Error(
        'SyncEngine: Firebase session but Firebase is not configured — refusing to ack on the mirror alone',
      );
    } else if (session.provider === 'supabase' && !supabaseConfigured) {
      throw new Error(
        'SyncEngine: Supabase session but Supabase URL is not configured',
      );
    }

    switch (op.operationType) {
      case 'UPSERT_MATCH': {
        const scorecard: MatchScorecard = op.payload;

        // Normalize createdAt so it remains strictly immutable on subsequent updates
        const matchCreatedAt = scorecard.createdAt || scorecard.updatedAt || new Date().toISOString();
        if (!scorecard.createdAt) {
          scorecard.createdAt = matchCreatedAt;
        }

        // Gather any ball-by-ball domain events from local Dexie so
        // events replicate across devices. D-2: this gather used to
        // live ONLY in the Firestore branch below, so the Supabase
        // write uploaded the raw payload — and locally built
        // scorecards never embed events — meaning Supabase-provider
        // restores arrived with scorecard aggregates but NO event
        // history, permanently. Both backends now replicate the
        // same complete scorecard_data.
        let eventsForReplication = scorecardEvents(scorecard);
        if (!eventsForReplication || eventsForReplication.length === 0) {
          try {
            eventsForReplication = await db.match_events.where('matchId').equals(scorecard.id).sortBy('version');
          } catch {
            // Non-blocking
          }
        }

        const scorecardPayload = {
          ...scorecard,
          events: eventsForReplication && eventsForReplication.length > 0 ? eventsForReplication : undefined,
        };

        // Bug Hunt 6 BH6-35: the serialized copy that BOTH
        // backends store must NOT carry the sharing fields.
        // The Wave R2 fix moved sharing truth to the
        // matches/{id}/sharing/state subdocument and stopped
        // writing the fields as match-document keys — but they
        // still rode inside this scorecard_data blob, so every
        // PUBLIC match exposed its scorer list and the active
        // claim to any reader (Firestore public reads and the
        // Supabase public view alike), defeating the R2 privacy
        // goal. The strip applies ONLY to this serialized copy:
        // the local Dexie record (op.payload / scorecard) keeps
        // its fields untouched, and pull paths converge sharing
        // from the subdocument (applySharingState), tolerating
        // the fields' absence here.
        delete scorecardPayload.scorerUids;
        delete scorecardPayload.activeScorerUid;
        // Bug Hunt 6 BH6-13: the event-chunk count stamp is a
        // Firestore-light-payload-only wire field (set on the
        // branch's own copy below); a record that somehow
        // carries one locally must not leak it into either
        // backend's stored copy.
        delete (scorecardPayload as Record<string, unknown>)[
          EVENT_CHUNK_COUNT_KEY
        ];

        const payloadToUpload = {
          id: scorecard.id,
          // Phase 3.1a: a listed scorer pushing a shared match
          // must not re-attribute it to themself — the record's
          // own userId (the owner) wins; owner pushes carry
          // their own uid or none, so they are unchanged.
          user_id: scorecard.userId || userId,
          team_a: scorecard.teamA,
          team_b: scorecard.teamB,
          toss_winner: scorecard.tossWinner,
          toss_decision: scorecard.tossDecision,
          total_overs: scorecard.totalOvers,
          status: scorecard.status,
          current_innings: scorecard.currentInnings,
          target_score: scorecard.targetScore,
          venue: scorecard.venue,
          result: scorecard.result,
          scorecard_data: scorecardPayload,
          updated_at: scorecard.updatedAt || new Date().toISOString(),
        };

        if (!isPlaceholderOrEmpty(process.env.NEXT_PUBLIC_SUPABASE_URL)) {
          // Bug Hunt 6 BH6-10: LWW guard (Supabase leg). Read
          // the remote row's stamp first; a NEWER remote row
          // means this payload is a stale offline edit — skip
          // the upsert and let the pull converge. Best-effort:
          // an unreadable remote never blocks the write.
          let supabaseStale = false;
          try {
            const { data: remoteRow } = await supaClient
              .from('matches')
              .select('updated_at')
              .eq('id', scorecard.id)
              .maybeSingle();
            if (
              remoteRow &&
              this.isRemoteStampNewer(remoteRow.updated_at, scorecard.updatedAt)
            ) {
              supabaseStale = true;
            }
          } catch {
            // Proceed with the write — see above.
          }
          if (!supabaseStale) {
            try {
              const { error } = await supaClient.from('matches').upsert(payloadToUpload);
              if (error && session.provider === 'supabase') throw error;
              // Bug hunt 2026-11-26 D-L5: for a Firebase session a
              // failed Supabase dual-write used to be acked in complete
              // silence, leaving the two backends permanently diverged
              // with no signal anywhere. The op still succeeds on the
              // authoritative backend, but the divergence is now loud.
              if (error) {
                console.error(
                  '[SyncEngine] Supabase dual-write failed for a Firebase session — backends diverged for op',
                  op.clientOpId,
                  error,
                );
              }
            } catch (supaErr) {
              if (session.provider === 'supabase') throw supaErr;
            }
          }
        }

        // When authenticated via Firebase, also sync to Cloud Firestore
        if (session.provider === 'firebase' && checkFirebaseConfigured()) {
          try {
            const { doc, setDoc, getDoc } = await import('firebase/firestore');
            const { firestore } = await import('../auth/firebase');

            // Ensure result conforms to Firestore schema rules (must be string, null, or absent)
            const serializedResult = scorecard.result
              ? typeof scorecard.result === 'string'
                ? scorecard.result
                : JSON.stringify(scorecard.result)
              : null;

            // Phase 3.1a: the document's userId is the match
            // OWNER's uid, never the pushing session's — a
            // listed scorer's push would otherwise rewrite
            // ownership (and Firestore rules would deny the
            // update outright, since userId is immutable).
            // Wave R2: NO sharing fields ride this write at
            // all — neither owner's nor scorer's. They live on
            // the sharing/state subdocument now (the rules no
            // longer admit them on the match document), and
            // sharing changes travel as UPSERT_MATCH_SHARING
            // ops (below). Bug Hunt 6 BH6-35: the scorecard_data
            // blob no longer embeds them either (stripped from
            // scorecardPayload at construction) — the LOCAL
            // record keeps its fields, the subdocument is the
            // cloud truth and wins at pull time
            // (applySharingState).
            //
            // Wave Y2 (audit #10): the Firestore scorecard_data
            // is LIGHT — the scorecard core WITHOUT the embedded
            // event array. The events travel as eventChunks
            // subdocuments (pushEventChunks, below), so this
            // document stays ~60 KB no matter how long the match
            // runs. This is also the migration: the first Y2
            // push of a pre-Y2 match overwrites scorecard_data
            // with the light shape (merge replaces the map
            // wholesale — the events simply leave it; no
            // deleteField is needed for a field inside a map
            // value) while uploading the full chunk set, because
            // this device has no stored checksums yet. The
            // Supabase write above deliberately keeps the FULL
            // payload (see the file header: mirror divergence).
            const lightScorecardPayload: Record<string, unknown> = {
              ...(scorecardPayload as Record<string, unknown>),
            };
            delete lightScorecardPayload.events;
            // BH6-13: no stale stamp rides the light payload —
            // the only stamp is the fresh one the branch sets
            // from this push's chunk plan (below).
            delete lightScorecardPayload[EVENT_CHUNK_COUNT_KEY];

            const matchDocData = stripUndefinedForFirestore({
              id: scorecard.id,
              userId: scorecard.userId || session.uid,
              teamA: scorecard.teamA,
              teamB: scorecard.teamB,
              tossWinner: scorecard.tossWinner || null,
              tossDecision: scorecard.tossDecision || null,
              totalOvers: scorecard.totalOvers,
              status: scorecard.status || 'ONGOING',
              currentInnings: scorecard.currentInnings || 1,
              targetScore: scorecard.targetScore || null,
              venue: scorecard.venue || null,
              result: serializedResult,
              // Wave Y1 (audit #6 remainder): default PRIVATE.
              // A record whose isPublic flag was never set is
              // private on the cloud until the user explicitly
              // shares it — the old `?? true` fallback silently
              // published every unset-flag record (and, with it,
              // its full scorecard_data) to public reads.
              // Records carrying an explicit flag are untouched;
              // match CREATION defaults are a separate, deliberate
              // UX choice and are not changed here.
              isPublic: scorecard.isPublic ?? false,
              scorecard_data: lightScorecardPayload,
              createdAt: matchCreatedAt,
              updatedAt: scorecard.updatedAt || new Date().toISOString(),
            });

            // Wave Y2 size guard (MATCH_DOC_SIZE_GUARD_BYTES):
            // refuse the write BEFORE the network when the
            // serialized document is anywhere near Firestore's
            // 1 MiB cap, with a clear reason the parked op
            // carries and the error log records — instead of an
            // opaque server rejection. The light payload makes
            // this a safety net; it can only trip on payload
            // shapes nobody foresaw.
            const matchDocBytes = utf8ByteLength(JSON.stringify(matchDocData));
            if (matchDocBytes > MATCH_DOC_SIZE_GUARD_BYTES) {
              const guardError = new Error(
                `Match document for ${scorecard.id} exceeds the ${MATCH_DOC_SIZE_GUARD_BYTES}-byte sync size guard (serialized ${matchDocBytes} bytes); Firestore write skipped to avoid a server rejection at the 1 MiB document limit.`,
              );
              reportError(guardError, 'SyncEngine.UPSERT_MATCH.sizeGuard');
              throw guardError;
            }

            // Bug Hunt 6 BH6-10: LWW guard (Firestore leg). A
            // NEWER remote document means this payload is a
            // stale offline edit — skip BOTH the document write
            // and the chunk upload (the chunks belong to the
            // payload's older log and would corrupt the newer
            // remote's reassembly), and let the pull phase of
            // this syncNow converge the record. Best-effort: an
            // unreadable remote never blocks the write.
            let firestoreStale = false;
            try {
              const remoteSnap = await getDoc(
                doc(firestore, 'matches', scorecard.id),
              );
              if (remoteSnap.exists()) {
                const remoteData = remoteSnap.data() as Record<string, any>;
                const remoteStamp =
                  remoteData.updatedAt ?? remoteData.scorecard_data?.updatedAt;
                if (this.isRemoteStampNewer(remoteStamp, scorecard.updatedAt)) {
                  firestoreStale = true;
                }
              }
            } catch {
              // Proceed with the write — see above.
            }

            if (!firestoreStale) {
              // Bug Hunt 6 BH6-49 + BH6-13: plan the chunk
              // writes BEFORE any Firestore write of this op.
              // The plan byte-splits oversized ranges; a single
              // event too large for any grid-valid chunk
              // document fails the op HERE — before the network —
              // with a clear, reported reason, instead of an
              // opaque server rejection mid-upload. The plan's
              // document count is also the completeness stamp
              // (BH6-13) the light document carries so pullers
              // can tell a complete chunk set from a mid-push
              // partial one.
              let chunkPlan: PlannedEventChunk[];
              try {
                chunkPlan = planEventChunkWrites(eventsForReplication ?? []);
              } catch (planErr) {
                const guardError = new Error(
                  `Event chunk sync for match ${scorecard.id} cannot proceed: ${
                    planErr instanceof Error ? planErr.message : String(planErr)
                  }`,
                );
                reportError(guardError, 'SyncEngine.UPSERT_MATCH.chunkSizeGuard');
                throw guardError;
              }
              if (chunkPlan.length > 0) {
                (matchDocData.scorecard_data as Record<string, unknown>)[
                  EVENT_CHUNK_COUNT_KEY
                ] = chunkPlan.length;
              }

              await setDoc(doc(firestore, 'matches', scorecard.id), matchDocData, { merge: true });

              // Wave Y2: the event log itself, as chunks. Runs
              // after the document write so a pulled match always
              // has its (light) document before its chunks are
              // discovered; a chunk failure fails the op, whose
              // retry redoes both writes idempotently.
              await this.pushEventChunks(scorecard.id, chunkPlan);
            }
          } catch (fsErr) {
            console.warn('[SyncEngine] Firestore match sync notice:', fsErr);
            throw fsErr;
          }
        }
        break;
      }

      case 'UPSERT_MATCH_SHARING': {
        // Phase 3.1a, relocated by Wave R2: carries ONLY the
        // sharing fields of a match (scorerUids + the scoring
        // claim) to the sharing/state SUBDOCUMENT, where the
        // rules now read them — never to the match document.
        // A merge setDoc on the subdocument alone, so a claim
        // hand-off can never clobber scorecard content written
        // by the current scorer.
        // Field shape on the subdocument: the claim keys are
        // ABSENT when unclaimed (deleteField on merge), the
        // claimed-at stamp is an epoch-ms NUMBER (the local
        // record's ISO string, converted here), and joinToken
        // is always cleared — a sharing write is the "next
        // sharing write" the rules' joinToken discipline waits
        // for (a stale join proof never survives one). The
        // owner's inviteToken is NOT carried by this op: merge
        // leaves it untouched.
        // Bug Hunt 6 (BH6-01/02/16/36): the op now carries a
        // DELTA (SharingOpDelta) and the executor reads the
        // CURRENT cloud state first, applying the delta onto
        // it — never the queued snapshot wholesale; a
        // claim-only (non-owner) op writes no scorerUids key
        // at all; an op whose intent is already reflected
        // writes nothing; and a non-owner op meeting a MISSING
        // state (a rules-denied create by construction) is
        // dropped with its phantom local claim reverted
        // instead of parking FAILED. Ops queued by pre-BH6
        // builds carry no delta and take the guarded legacy
        // path at the bottom of this case.
        // Firestore-only: the rules are the enforcement point,
        // and syncNow holds these ops under non-Firebase
        // sessions. A setDoc (not updateDoc) so the FIRST
        // sharing write creates the subdocument; the rules'
        // create branch requires the parent match document to
        // exist and belong to the writer, which the FIFO order
        // guarantees in practice (the match's UPSERT_MATCH is
        // queued ahead of its sharing ops) — a violation fails
        // into the normal retry/parking machinery.
        const sharing = op.payload as {
          id?: string;
          ownerUid?: string | null;
          scorerUids?: string[];
          activeScorerUid?: string | null;
          activeScorerClaimedAt?: string | null;
          updatedAt?: string;
          sharingDelta?: SharingOpDelta;
        };
        const sharingId = sharing?.id || op.entityId;
        if (sharingId && checkFirebaseConfigured()) {
          const { doc, setDoc, updateDoc, deleteField, getDoc } = await import('firebase/firestore');
          const { firestore } = await import('../auth/firebase');
          const stateRef = doc(firestore, 'matches', sharingId, 'sharing', 'state');
          const claimedAtMs =
            typeof sharing.activeScorerClaimedAt === 'string'
              ? Date.parse(sharing.activeScorerClaimedAt)
              : NaN;
          const hasClaim =
            typeof sharing.activeScorerUid === 'string' &&
            sharing.activeScorerUid.length > 0;
          const payloadList = sharingStateScorerUids({
            scorerUids: sharing.scorerUids,
          });
          const sameUidSet = (a: string[], b: string[]): boolean =>
            a.length === b.length && a.every((u) => b.includes(u));

          // Bug Hunt 6 BH6-01/02: read the CURRENT cloud state
          // before writing anything. The pre-BH6 executor wrote
          // the op's queued snapshot wholesale, so a parked op
          // reviving late (or any op racing a join) evicted
          // scorers who had joined since the snapshot and
          // resurrected scorers removed since. A read failure
          // with permission-denied / not-found means the same
          // as absence for the branches below (a listed scorer
          // reading a never-created state is denied by the
          // rules); any other failure aborts the op into the
          // normal retry machinery.
          let cloudState: Record<string, unknown> | null = null;
          let cloudStateMissing = false;
          try {
            const snap = await getDoc(stateRef);
            if (snap.exists()) {
              cloudState = snap.data() as Record<string, unknown>;
            } else {
              cloudStateMissing = true;
            }
          } catch (err) {
            const code = (err as { code?: string } | null)?.code;
            if (code === 'permission-denied' || code === 'not-found') {
              cloudStateMissing = true;
            } else {
              throw err;
            }
          }

          // Who is executing: the payload's owner stamp, or —
          // when the state is missing or the op is a legacy one
          // — the match document's own userId (read best
          // effort; an unreadable document proves nothing).
          let matchData: Record<string, unknown> | null = null;
          if (cloudStateMissing || !sharing.sharingDelta) {
            try {
              const mSnap = await getDoc(doc(firestore, 'matches', sharingId));
              if (mSnap.exists()) {
                matchData = mSnap.data() as Record<string, unknown>;
              }
            } catch {
              matchData = null;
            }
          }
          const isOwnerExecution =
            (!!sharing.ownerUid && sharing.ownerUid === session.uid) ||
            (!!matchData && matchData.userId === session.uid);

          // Wave R2 migration cleanup, owner executions only:
          // strip the legacy top-level sharing keys off the
          // match document (the pull migration does the same on
          // sight; whichever runs first wins, the other finds
          // nothing to do). A scorer's execution must NOT
          // attempt it — the match-document rules admit no
          // scorer write there outside the claim model — and a
          // failure must not fail the subdocument write, so
          // this is best-effort throughout.
          const stripLegacyTopLevelKeys = async (): Promise<void> => {
            try {
              await updateDoc(doc(firestore, 'matches', sharingId), {
                scorerUids: deleteField(),
                activeScorerUid: deleteField(),
                activeScorerClaimedAt: deleteField(),
              });
            } catch {
              // Match document absent (its UPSERT_MATCH has not
              // landed — it will be created WITHOUT the legacy
              // keys, so there is nothing to clean) or already
              // migrated. Never fail the sharing op for it.
            }
          };

          const delta = sharing.sharingDelta;
          if (cloudStateMissing && !isOwnerExecution) {
            // Bug Hunt 6 BH6-36: a non-owner op with NO cloud
            // state can only be a CREATE, and state creation is
            // owner-only — the write is rules-denied by
            // construction (the pre-migration first-claim case).
            // Retrying it only parks it FAILED while the local
            // record keeps a phantom claim. Drop the op row
            // (syncNow's ack path treats the vanished row as
            // done) and revert the local claim when it is still
            // exactly the claim this op carried; convergence
            // handles the rest.
            try {
              await db.sync_queue.delete(op.clientOpId);
            } catch {
              // If even the drop fails, returning normally still
              // leaves the row for the standard machinery.
            }
            if (hasClaim) {
              try {
                const local = await db.matches.get(sharingId);
                if (
                  local &&
                  (local.activeScorerUid ?? null) === sharing.activeScorerUid &&
                  (local.activeScorerClaimedAt ?? null) ===
                    (sharing.activeScorerClaimedAt ?? null)
                ) {
                  await db.matches.update(sharingId, {
                    activeScorerUid: null,
                    activeScorerClaimedAt: null,
                  });
                }
              } catch {
                // Bookkeeping only — the next pull converges.
              }
            }
          } else if (delta) {
            // ── Delta path (BH6-01/02/16): apply the op's
            // intended adds/removes onto the CURRENT cloud
            // list; the claim moves only when this change
            // touched it; a claim-only op never writes the
            // list at all.
            const baseList = sharingStateScorerUids({
              scorerUids: delta.baseScorerUids,
            });
            // The base the delta applies onto: the live cloud
            // list when the state exists; the legacy top level
            // when this write creates the state for a
            // pre-migration match; otherwise the op's own base
            // (a first create — the post-change snapshot IS
            // the result).
            const cloudList = cloudState
              ? sharingStateScorerUids(cloudState)
              : matchData && hasLegacyTopLevelSharing(matchData)
                ? sharingStateScorerUids(matchData)
                : baseList;
            const added = payloadList.filter((u) => !baseList.includes(u));
            const removed = baseList.filter((u) => !payloadList.includes(u));
            const nextList = cloudList.filter((u) => !removed.includes(u));
            for (const u of added) {
              if (!nextList.includes(u)) nextList.push(u);
            }
            const cloudClaimUid =
              cloudState && typeof cloudState.activeScorerUid === 'string'
                ? cloudState.activeScorerUid
                : null;
            const cloudClaimMs =
              cloudState && typeof cloudState.activeScorerClaimedAt === 'number'
                ? cloudState.activeScorerClaimedAt
                : NaN;
            const claimReflected =
              !delta.claimTouched ||
              (cloudClaimUid === (hasClaim ? sharing.activeScorerUid : null) &&
                (!hasClaim || cloudClaimMs === claimedAtMs));
            const listReflected = sameUidSet(nextList, cloudList);
            // BH6-01(b): an op whose intent is already fully
            // reflected writes NOTHING — unless a stale
            // joinToken is still sitting on the state, which
            // only a real write clears (the rules' joinToken
            // discipline waits for exactly that next write).
            const joinTokenPresent = !!cloudState && 'joinToken' in cloudState;
            const fullyReflected =
              !!cloudState &&
              claimReflected &&
              (delta.claimOnly || listReflected) &&
              !joinTokenPresent;
            if (!fullyReflected) {
              const writeData: Record<string, unknown> = {};
              if (!delta.claimOnly) {
                writeData.scorerUids = nextList;
              }
              if (delta.claimTouched) {
                writeData.activeScorerUid = hasClaim
                  ? sharing.activeScorerUid
                  : deleteField();
                writeData.activeScorerClaimedAt =
                  hasClaim && Number.isFinite(claimedAtMs)
                    ? claimedAtMs
                    : deleteField();
              }
              writeData.joinToken = deleteField();
              await setDoc(
                stateRef,
                stripUndefinedForFirestore(writeData),
                { merge: true },
              );
            }
            if (isOwnerExecution) {
              await stripLegacyTopLevelKeys();
            }
          } else {
            // ── Legacy path: an op queued by a pre-BH6 build
            // carries only the full snapshot. The state
            // document may not carry an updatedAt field (the
            // rules' hasOnly forbids it), so the state's own
            // freshness stamp is its claim stamp: when the
            // cloud claim is NEWER than the op and the cloud
            // state differs from the snapshot, the cloud has
            // moved on — skip the write and let convergence
            // win (BH6-01c). Otherwise apply the snapshot
            // exactly as the pre-BH6 executor did.
            const payloadMs =
              typeof sharing.updatedAt === 'string'
                ? Date.parse(sharing.updatedAt)
                : NaN;
            const cloudClaimMs =
              cloudState && typeof cloudState.activeScorerClaimedAt === 'number'
                ? cloudState.activeScorerClaimedAt
                : NaN;
            const cloudClaimUid =
              cloudState && typeof cloudState.activeScorerUid === 'string'
                ? cloudState.activeScorerUid
                : null;
            const stateDiffers =
              !!cloudState &&
              (!sameUidSet(sharingStateScorerUids(cloudState), payloadList) ||
                cloudClaimUid !== (hasClaim ? sharing.activeScorerUid : null));
            const cloudIsNewer =
              Number.isFinite(cloudClaimMs) &&
              Number.isFinite(payloadMs) &&
              cloudClaimMs > payloadMs;
            if (!(cloudState && cloudIsNewer && stateDiffers)) {
              await setDoc(
                stateRef,
                stripUndefinedForFirestore({
                  scorerUids: payloadList,
                  activeScorerUid: hasClaim ? sharing.activeScorerUid : deleteField(),
                  activeScorerClaimedAt:
                    hasClaim && Number.isFinite(claimedAtMs) ? claimedAtMs : deleteField(),
                  joinToken: deleteField(),
                }),
                { merge: true },
              );
              if (isOwnerExecution) {
                await stripLegacyTopLevelKeys();
              }
            }
          }
        }
        break;
      }

      case 'DELETE_MATCH': {
        const id = op.payload?.id || op.entityId;
        if (id && !(await this.deleteSupersededByRemote(op, 'matches', id))) {
          if (!isPlaceholderOrEmpty(process.env.NEXT_PUBLIC_SUPABASE_URL)) {
            try {
              let query = supaClient.from('matches').delete().eq('id', id);
              if (userId) query = query.eq('user_id', userId);
              const { error } = await query;
              if (error && session.provider === 'supabase') throw error;
            // Bug hunt 2026-11-26 D-L5: for a Firebase session a
            // failed Supabase dual-write used to be acked in complete
            // silence, leaving the two backends permanently diverged
            // with no signal anywhere. The op still succeeds on the
            // authoritative backend, but the divergence is now loud.
            if (error) {
              console.error(
                '[SyncEngine] Supabase dual-write failed for a Firebase session — backends diverged for op',
                op.clientOpId,
                error,
              );
            }
            } catch (supaErr) {
              if (session.provider === 'supabase') throw supaErr;
            }
          }

          if (session.provider === 'firebase' && checkFirebaseConfigured()) {
            // Wave Y2: the eventChunks subcollection does not
            // die with its parent document — delete the chunks
            // first (best-effort: a cleanup failure must not
            // block the match delete itself; an orphaned chunk
            // under a deleted match is inert, the R2 orphan
            // class) and drop this device's chunk checksums.
            try {
              const { collection, getDocs, deleteDoc: delDoc } = await import('firebase/firestore');
              const { firestore } = await import('../auth/firebase');
              const chunksSnap = await getDocs(
                collection(firestore, 'matches', id, 'eventChunks'),
              );
              for (const chunkDoc of chunksSnap.docs) {
                await delDoc(chunkDoc.ref);
              }
            } catch {
              // Best effort — see above.
            }
            try {
              await db.sync_meta.delete(id);
            } catch {
              // Bookkeeping only.
            }
            try {
              const { doc, deleteDoc } = await import('firebase/firestore');
              const { firestore } = await import('../auth/firebase');
              // Bug Hunt 6 BH6-19: the sharing/state
              // subdocument must be deleted BEFORE the match
              // document — its delete rule evaluates ownership
              // through the parent, so once the parent is gone
              // the state is a permanent orphan (still joinable
              // via the retired invite link, and a later restore
              // of the match would resurrect its revoked
              // scorers + token). deleteDoc on an absent state
              // succeeds silently, so a match that never had
              // one proceeds unchanged.
              await deleteDoc(doc(firestore, 'matches', id, 'sharing', 'state'));
              await deleteDoc(doc(firestore, 'matches', id));
            } catch (fsErr) {
              console.warn('[SyncEngine] Firestore match delete notice:', fsErr);
              throw fsErr;
            }
          }
        }
        break;
      }

      case 'UPSERT_TEAM': {
        const team = op.payload;
        // When Supabase is configured, upsert to Supabase
        if (!isPlaceholderOrEmpty(process.env.NEXT_PUBLIC_SUPABASE_URL)) {
          const { error } = await supaClient.from('teams').upsert({
            id: team.id,
            user_id: team.userId || userId,
            name: team.name,
            captain: team.captain || '',
            manager: team.manager || '',
            players: team.players || [],
            // D-6: the record's OWN updatedAt, like matches and
            // tournaments send. This used to stamp upload time,
            // and the Supabase team pull writes the row's
            // updated_at back as the local record's updatedAt —
            // the inflated stamp made stale content win
            // last-writer comparisons on other devices.
            updated_at: team.updatedAt || team.createdAt || new Date().toISOString(),
          });
          if (error && session.provider === 'supabase') throw error;
            // Bug hunt 2026-11-26 D-L5: for a Firebase session a
            // failed Supabase dual-write used to be acked in complete
            // silence, leaving the two backends permanently diverged
            // with no signal anywhere. The op still succeeds on the
            // authoritative backend, but the divergence is now loud.
            if (error) {
              console.error(
                '[SyncEngine] Supabase dual-write failed for a Firebase session — backends diverged for op',
                op.clientOpId,
                error,
              );
            }
        }

        // When authenticated via Firebase, also sync to Cloud Firestore
        if (session.provider === 'firebase' && checkFirebaseConfigured()) {
          try {
            const { doc, setDoc } = await import('firebase/firestore');
            const { firestore } = await import('../auth/firebase');
            // Bug Hunt 6 BH6-10: LWW guard — a newer remote
            // team means this payload is stale; stand down and
            // let the pull converge.
            if (
              !(await this.remoteDocIsNewer(firestore, ['teams', team.id], team.updatedAt))
            ) {
              await setDoc(doc(firestore, 'teams', team.id), stripUndefinedForFirestore({
                id: team.id,
                userId: team.userId || session.uid,
                name: team.name,
                captain: team.captain || '',
                manager: team.manager || '',
                players: team.players || [],
                createdAt: team.createdAt || new Date().toISOString(),
                updatedAt: team.updatedAt || new Date().toISOString(),
              }), { merge: true });
            }
          } catch (fsErr) {
            console.warn('[SyncEngine] Firestore team sync notice:', fsErr);
            throw fsErr;
          }
        }
        break;
      }

      case 'DELETE_TEAM': {
        const id = op.payload?.id || op.entityId;
        if (id && !(await this.deleteSupersededByRemote(op, 'teams', id))) {
          if (!isPlaceholderOrEmpty(process.env.NEXT_PUBLIC_SUPABASE_URL)) {
            let query = supaClient.from('teams').delete().eq('id', id);
            if (userId) query = query.eq('user_id', userId);
            const { error } = await query;
            if (error && session.provider === 'supabase') throw error;
            // Bug hunt 2026-11-26 D-L5: for a Firebase session a
            // failed Supabase dual-write used to be acked in complete
            // silence, leaving the two backends permanently diverged
            // with no signal anywhere. The op still succeeds on the
            // authoritative backend, but the divergence is now loud.
            if (error) {
              console.error(
                '[SyncEngine] Supabase dual-write failed for a Firebase session — backends diverged for op',
                op.clientOpId,
                error,
              );
            }
          }

          if (session.provider === 'firebase' && checkFirebaseConfigured()) {
            try {
              const { doc, deleteDoc } = await import('firebase/firestore');
              const { firestore } = await import('../auth/firebase');
              await deleteDoc(doc(firestore, 'teams', id));
            } catch (fsErr) {
              console.warn('[SyncEngine] Firestore team delete notice:', fsErr);
              throw fsErr;
            }
          }
        }
        break;
      }

      case 'UPSERT_TOURNAMENT': {
        // Bug Hunt 6 BH6-11: the payload must ALWAYS serialize a
        // valid format. A legacy record's undefined format was
        // dropped by stripUndefinedForFirestore, leaving the doc
        // without a field the rules' hasAll requires — the write
        // was denied and the tournament never synced. Resolve it
        // (fixtures carry the signal; default knockout) before
        // either backend sees the record.
        const tourney = { ...op.payload, format: resolveTournamentFormat(op.payload) };
        if (!isPlaceholderOrEmpty(process.env.NEXT_PUBLIC_SUPABASE_URL)) {
          const { error } = await supaClient.from('tournaments').upsert({
            id: tourney.id,
            user_id: tourney.userId || userId,
            name: tourney.name,
            format: tourney.format,
            tournament_data: tourney,
            updated_at: tourney.updatedAt || new Date().toISOString(),
          });
          if (error && session.provider === 'supabase') throw error;
            // Bug hunt 2026-11-26 D-L5: for a Firebase session a
            // failed Supabase dual-write used to be acked in complete
            // silence, leaving the two backends permanently diverged
            // with no signal anywhere. The op still succeeds on the
            // authoritative backend, but the divergence is now loud.
            if (error) {
              console.error(
                '[SyncEngine] Supabase dual-write failed for a Firebase session — backends diverged for op',
                op.clientOpId,
                error,
              );
            }
        }

        // When authenticated via Firebase, also sync to Cloud Firestore
        if (session.provider === 'firebase' && checkFirebaseConfigured()) {
          try {
            const { doc, setDoc } = await import('firebase/firestore');
            const { firestore } = await import('../auth/firebase');
            // Bug Hunt 6 BH6-10: LWW guard — see UPSERT_TEAM.
            if (
              !(await this.remoteDocIsNewer(firestore, ['tournaments', tourney.id], tourney.updatedAt))
            ) {
              await setDoc(doc(firestore, 'tournaments', tourney.id), stripUndefinedForFirestore({
                id: tourney.id,
                userId: tourney.userId || session.uid,
                name: tourney.name,
                format: tourney.format,
                teams: tourney.teams || [],
                fixtures: tourney.fixtures || [],
                leagueMeetings: tourney.leagueMeetings || 1,
                matchOvers: tourney.matchOvers || 20,
                champion: tourney.champion || null,
                createdAt: tourney.createdAt || new Date().toISOString(),
                updatedAt: tourney.updatedAt || new Date().toISOString(),
              }), { merge: true });
            }
          } catch (fsErr) {
            console.warn('[SyncEngine] Firestore tournament sync notice:', fsErr);
            throw fsErr;
          }
        }
        break;
      }

      case 'DELETE_TOURNAMENT': {
        const id = op.payload?.id || op.entityId;
        if (id && !(await this.deleteSupersededByRemote(op, 'tournaments', id))) {
          if (!isPlaceholderOrEmpty(process.env.NEXT_PUBLIC_SUPABASE_URL)) {
            let query = supaClient.from('tournaments').delete().eq('id', id);
            if (userId) query = query.eq('user_id', userId);
            const { error } = await query;
            if (error && session.provider === 'supabase') throw error;
            // Bug hunt 2026-11-26 D-L5: for a Firebase session a
            // failed Supabase dual-write used to be acked in complete
            // silence, leaving the two backends permanently diverged
            // with no signal anywhere. The op still succeeds on the
            // authoritative backend, but the divergence is now loud.
            if (error) {
              console.error(
                '[SyncEngine] Supabase dual-write failed for a Firebase session — backends diverged for op',
                op.clientOpId,
                error,
              );
            }
          }

          if (session.provider === 'firebase' && checkFirebaseConfigured()) {
            try {
              const { doc, deleteDoc } = await import('firebase/firestore');
              const { firestore } = await import('../auth/firebase');
              await deleteDoc(doc(firestore, 'tournaments', id));
            } catch (fsErr) {
              console.warn('[SyncEngine] Firestore tournament delete notice:', fsErr);
              throw fsErr;
            }
          }
        }
        break;
      }

      case 'UPSERT_GROUND': {
        const ground: CricketGround = op.payload;
        if (!isPlaceholderOrEmpty(process.env.NEXT_PUBLIC_SUPABASE_URL)) {
          try {
            const { error } = await supaClient.from('grounds').upsert({
              id: ground.id,
              user_id: ground.userId || userId,
              name: ground.name,
              latitude: ground.latitude,
              longitude: ground.longitude,
              google_place_id: ground.googlePlaceId,
              address: ground.address,
              updated_at: ground.updatedAt || new Date().toISOString(),
            });
            if (error && error.code !== '42P01' && session.provider === 'supabase') throw error;
            if (error && error.code !== '42P01') {
              console.error(
                '[SyncEngine] Supabase dual-write failed for a Firebase session — backends diverged for op',
                op.clientOpId,
                error,
              );
            }
          } catch (e: any) {
            if (e?.code !== '42P01' && session.provider === 'supabase') throw e;
          }
        }

        if (session.provider === 'firebase' && checkFirebaseConfigured()) {
          try {
            const { doc, setDoc } = await import('firebase/firestore');
            const { firestore } = await import('../auth/firebase');
            // Bug Hunt 6 BH6-10: LWW guard — see UPSERT_TEAM.
            if (
              !(await this.remoteDocIsNewer(firestore, ['grounds', ground.id], ground.updatedAt))
            ) {
              await setDoc(doc(firestore, 'grounds', ground.id), stripUndefinedForFirestore({
              id: ground.id,
              userId: ground.userId || session.uid,
              name: ground.name,
              latitude: ground.latitude,
              longitude: ground.longitude,
              accuracy: ground.accuracy ?? null,
              locationSource: ground.locationSource || null,
              googlePlaceId: ground.googlePlaceId || null,
              address: ground.address || null,
              referencePlaceId: ground.referencePlaceId || null,
              referencePlaceName: ground.referencePlaceName || null,
              referenceLatitude: ground.referenceLatitude ?? null,
              referenceLongitude: ground.referenceLongitude ?? null,
              referenceDistanceMeters: ground.referenceDistanceMeters ?? null,
              isProvisional: ground.isProvisional ?? false,
              isUserConfirmed: ground.isUserConfirmed ?? false,
              isUserDefined: ground.isUserDefined ?? false,
              namingSource: ground.namingSource || null,
              confidenceScore: ground.confidenceScore ?? null,
              detectionRadiusMeters: ground.detectionRadiusMeters ?? null,
              createdAt: ground.createdAt || ground.updatedAt || new Date().toISOString(),
              updatedAt: ground.updatedAt || new Date().toISOString(),
              }), { merge: true });
            }
          } catch (fsErr) {
            console.warn('[SyncEngine] Firestore ground sync notice:', fsErr);
            throw fsErr;
          }
        }
        break;
      }

      case 'DELETE_GROUND': {
        const id = op.payload?.id || op.entityId;
        if (id && !(await this.deleteSupersededByRemote(op, 'grounds', id))) {
          if (!isPlaceholderOrEmpty(process.env.NEXT_PUBLIC_SUPABASE_URL)) {
            try {
              let query = supaClient.from('grounds').delete().eq('id', id);
              if (userId) query = query.eq('user_id', userId);
              await query;
            } catch (e) {
              // Tolerate if table is missing remotely
            }
          }

          if (session.provider === 'firebase' && checkFirebaseConfigured()) {
            try {
              const { doc, deleteDoc } = await import('firebase/firestore');
              const { firestore } = await import('../auth/firebase');
              await deleteDoc(doc(firestore, 'grounds', id));
            } catch (fsErr) {
              console.warn('[SyncEngine] Firestore ground delete notice:', fsErr);
              throw fsErr;
            }
          }
        }
        break;
      }

      default:
        // B4: unreachable behind the KNOWN_OPS precheck; kept so
        // a future op type cannot silently ack.
        throw new Error(
          `SyncEngine: unhandled operation type ${String(op.operationType)}`,
        );
    }
  }

  /**
   * True when a local entity still carries work the cloud has
   * not acknowledged: a PENDING *or FAILED* queued op for it, or
   * the record itself flagged PENDING/CONFLICT. P3-M3: parked
   * FAILED ops hold the user's newest payload, so they must
   * trigger the same conflict protection as pending ones —
   * counting only PENDING let a newer remote copy silently
   * overwrite the local entity while its failed op sat queued.
   */
  private static async hasUnsyncedLocalChanges(
    entityId: string,
    localSyncStatus?: string
  ): Promise<boolean> {
    if (localSyncStatus === 'PENDING' || localSyncStatus === 'CONFLICT') {
      return true;
    }
    try {
      const count = await db.sync_queue
        .where('entityId')
        .equals(entityId)
        .and((r) => r.status === 'PENDING' || r.status === 'FAILED')
        .count();
      return count > 0;
    } catch {
      // B7 fail-closed: if the queue cannot be read, assume
      // unsynced local work exists — the pull then branches
      // instead of overwriting. The old `false` let a Dexie
      // hiccup silently clobber local edits.
      return true;
    }
  }

  /**
   * P3-M6: conflict branches used to be re-minted on EVERY
   * conflicting pull (a fresh `${id}_local_conflict_${ts}` each
   * time), so a long-lived conflict accumulated duplicate
   * "(Local Conflict)" copies. Reuse the existing branch id for
   * a primary record when one exists — the caller refreshes its
   * content with the latest local copy — and mint a new id only
   * for the first conflict.
   */
  private static async conflictBranchIdFor(
    table: { where: (index: string) => any },
    primaryId: string
  ): Promise<string> {
    const prefix = `${primaryId}_local_conflict_`;
    try {
      const existing = await table.where('id').startsWith(prefix).first();
      if (existing?.id) return existing.id as string;
    } catch {
      // Fall through to minting a fresh branch id.
    }
    return `${prefix}${Date.now()}`;
  }

  /**
   * D-1: preserve the local match as a conflict branch
   * INCLUDING its ball-by-ball log. Match history lives in the
   * match_events table, not on the scorecard record — and the
   * pull that creates the branch immediately converges the
   * primary id's events to the remote list
   * (applyRemoteMatchEvents), which used to delete the local
   * version's balls in the same pass that "preserved" it. The
   * local events are therefore embedded on the branch copy
   * first (the same structural `events` field pulls already
   * read via scorecardEvents); resolveConflict installs them
   * back if the user keeps the local version.
   */
  private static async preserveLocalMatchBranch(
    local: MatchScorecard,
    conflictBranchId: string
  ): Promise<void> {
    const preservedLocalCopy: MatchScorecard = {
      ...local,
      id: conflictBranchId,
      syncStatus: 'CONFLICT',
      isConflictBranch: true,
      teamA: `${local.teamA} (Local Conflict)`,
    };
    try {
      const localEvents = await db.match_events
        .where('matchId')
        .equals(local.id)
        .sortBy('version');
      if (localEvents.length > 0) {
        (preservedLocalCopy as MatchScorecard & { events?: unknown[] }).events =
          localEvents;
      }
    } catch {
      // Branching the scorecard must not fail because the log
      // snapshot did — a branch without events still preserves
      // the aggregates (the pre-D-1 behaviour).
    }
    await db.matches.put(preservedLocalCopy);
  }

  /**
   * P3-H2: applies a remote match's event list locally AND
   * converges deletions. Pull previously only bulkPut remote
   * events, so events deleted remotely (undo / over-log edits
   * on another device) survived locally forever — and were
   * later re-embedded into scorecard_data.events on this
   * device's next upsert, resurrecting them everywhere. After
   * writing the remote list, local events for the match whose
   * ids are absent from it are deleted.
   *
   * Guard: this runs ONLY when the remote scorecard actually
   * carries a non-empty events list. An absent or empty list
   * means "events not replicated in this payload" — never a
   * licence to wipe the local history.
   */
  private static async applyRemoteMatchEvents(
    matchId: string,
    remoteEventsRaw: unknown[] | undefined
  ): Promise<void> {
    if (!Array.isArray(remoteEventsRaw) || remoteEventsRaw.length === 0) return;
    const normalizedEvents = remoteEventsRaw.map((evt: any) => ({
      ...evt,
      eventId:
        evt.eventId ||
        evt.id ||
        `evt_${Date.now()}_${randomIdToken()}`,
      matchId: evt.matchId || matchId,
    }));
    await db.match_events.bulkPut(normalizedEvents);
    const remoteIds = new Set(normalizedEvents.map((e: any) => e.eventId as string));
    const localEvents = await db.match_events.where('matchId').equals(matchId).toArray();
    const staleIds = localEvents
      .filter((e: any) => !remoteIds.has(e.eventId))
      .map((e: any) => e.eventId as string);
    if (staleIds.length > 0) {
      await db.match_events.bulkDelete(staleIds);
    }
  }

  /** localStorage key for the Clear Database tombstone (D-4). */
  private static readonly DB_CLEARED_AT_KEY = 'csp_db_cleared_at';

  /**
   * D-4: epoch-ms of the user's last confirmed Clear Database,
   * written by the profile page BEFORE the wipe. It lives in
   * localStorage precisely because the wipe clears IndexedDB —
   * the marker must survive the database it describes. Null
   * when the database was never cleared on this device.
   */
  /**
   * Bug hunt 2026-11-26 D-M7: the D-4 tombstone used to live
   * forever, so on a multi-device account every record created on
   * ANOTHER device before the clear (and never edited since) was
   * suppressed — and tombstone-DELETEd from the cloud — on every
   * pull, forever. The marker now expires after a year: the clear's
   * own queued deletes drain within days, and a year on, the
   * marker's remaining effect is overwhelmingly the cross-device
   * bug rather than protection. (A complete fix needs per-device
   * provenance on cloud documents; the D-4 behaviour inside the
   * window is unchanged and still pinned by bughunt-data-fixes.)
   */
  private static readonly DB_CLEARED_TOMBSTONE_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;

  /**
   * Production Readiness 2026-12-16 (B1): the tombstone is
   * uid-scoped. It is stamped as JSON { at, uid } by
   * LocalDatabaseWipe; it applies ONLY to that account's pull.
   * The old global numeric marker meant user A clearing the
   * database suppressed — and cloud-DELETED — user B's records
   * when B signed in on the same device. A legacy numeric
   * marker cannot prove ownership, so it still suppresses
   * restore (the clear was deliberate) but never queues a
   * cloud delete (canDelete false).
   */
  private static readDbClearedTombstone(
    uid: string | null | undefined,
  ): { ms: number; canDelete: boolean } | null {
    try {
      if (typeof localStorage === 'undefined') return null;
      const raw = localStorage.getItem(this.DB_CLEARED_AT_KEY);
      if (!raw) return null;
      let ms: number;
      let canDelete = false;
      if (raw.trimStart().startsWith('{')) {
        const parsed = JSON.parse(raw) as { at?: unknown; uid?: unknown };
        ms = typeof parsed.at === 'number' ? parsed.at : NaN;
        const stampedUid =
          typeof parsed.uid === 'string' && parsed.uid ? parsed.uid : null;
        if (!uid || stampedUid !== uid) return null;
        canDelete = true;
      } else {
        ms = Number(raw);
      }
      if (!Number.isFinite(ms) || ms <= 0) return null;
      if (Date.now() - ms > this.DB_CLEARED_TOMBSTONE_MAX_AGE_MS) return null;
      return { ms, canDelete };
    } catch {
      return null;
    }
  }

  private static readDbClearedAtMs(uid?: string | null): number | null {
    return this.readDbClearedTombstone(uid)?.ms ?? null;
  }

  /**
   * D-7: true while a DELETE op for this entity sits in the
   * outbox unfinished — PENDING (including ops held because
   * they were queued under another user's session; "held" is a
   * property of a PENDING op, not a separate status) or parked
   * FAILED. While one exists, the record's local absence is
   * deliberate and a pull must not resurrect it.
   */
  private static async hasPendingDelete(entityId: string): Promise<boolean> {
    try {
      const count = await db.sync_queue
        .where('entityId')
        .equals(entityId)
        .and(
          (r) =>
            (r.status === 'PENDING' || r.status === 'FAILED') &&
            r.operationType.startsWith('DELETE_')
        )
        .count();
      return count > 0;
    } catch {
      // B7 fail-closed: an unreadable queue must not resurrect
      // a record whose DELETE may be sitting in it.
      return true;
    }
  }

  /**
   * D-4/D-7 gate for every pull section's "missing locally →
   * restore from cloud" branch. Returns true when the remote
   * record must NOT be restored:
   *
   *  - D-7: a DELETE for it is still queued — the user deleted
   *    it on purpose; restoring would resurrect it locally and,
   *    once the delete lands remotely, strand a local-only
   *    zombie with no remote twin and no op.
   *  - D-4: the user cleared the database at `clearedAtMs` and
   *    the remote record's own updatedAt is not newer than the
   *    clear — the clear was a deliberate permanent delete, so
   *    a tombstone DELETE is queued for the cloud copy instead
   *    (the hasPendingDelete check above deduplicates it on
   *    later pulls). Records NEWER than the clear restore
   *    normally.
   */
  private static async shouldSuppressCloudRestore(args: {
    deleteOperationType: SyncQueueRecord['operationType'];
    entityId: string;
    remoteUpdatedAt?: string | null;
    clearedAtMs: number | null;
    /**
     * B1: false when the tombstone may not delete this record —
     * a legacy unscoped marker, or a SHARED match (deleting it
     * would tombstone it for the owner and every scorer).
     * Suppression (not restoring locally) still applies.
     */
    allowTombstoneDelete?: boolean;
  }): Promise<boolean> {
    if (await this.hasPendingDelete(args.entityId)) return true;
    if (args.clearedAtMs == null) return false;
    const parsed = args.remoteUpdatedAt ? Date.parse(args.remoteUpdatedAt) : NaN;
    const remoteMs = Number.isFinite(parsed) ? parsed : 0;
    if (remoteMs > args.clearedAtMs) return false;
    if (args.allowTombstoneDelete !== false) {
      await this.queueMutation(
        args.deleteOperationType,
        { id: args.entityId },
        args.entityId
      );
    }
    return true;
  }

  /**
   * Wave R2: reads a match's sharing/state subdocument.
   * Returns its data, or null when the subdocument does not
   * exist OR cannot be read (a listed scorer reading a state
   * that was never created is denied by the rules — absence
   * and denial both mean "no sharing state" to the pull). A
   * document carrying keys outside SHARING_STATE_KEYS is not
   * a sharing state and is ignored (defensive; the rules lock
   * the shape on write, so this only fires on corruption).
   */
  private static async fetchSharingState(
    matchId: string,
  ): Promise<Record<string, unknown> | null> {
    try {
      const { doc, getDoc } = await import('firebase/firestore');
      const { firestore } = await import('../auth/firebase');
      const snap = await getDoc(
        doc(firestore, 'matches', matchId, 'sharing', 'state'),
      );
      if (!snap.exists()) return null;
      const data = snap.data() as Record<string, unknown>;
      if (
        Object.keys(data).some((key) => !SHARING_STATE_KEYS.includes(key))
      ) {
        return null;
      }
      return data;
    } catch {
      return null;
    }
  }

  /**
   * Wave R2 migration: a PRE-MIGRATION match document carries
   * the sharing fields at its top level and has no subdocument.
   * When the OWNER's pull meets one, the values move to the
   * subdocument (the legacy top level is the source — the same
   * precedence applyCloudSharingFields always gave it) and the
   * three top-level keys are deleteField()d off the match
   * document in a dedicated updateDoc. That deleteField write
   * is also the forcing function the R2 rules rely on: its
   * post-write document carries no legacy keys, so it is the
   * one update to a pre-migration document the new isValidMatch
   * admits; any other owner write to such a document is denied
   * (merge writes retain the keys) until the migration lands —
   * after which every write is clean. Best-effort: any failure
   * is swallowed and the next pull (or the next owner
   * UPSERT_MATCH_SHARING execution, which attempts the same
   * cleanup) retries. The deleteField update does not touch
   * updatedAt, so the pull's LWW comparison is undisturbed.
   */
  private static async migrateLegacySharing(
    matchId: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    try {
      const { doc, setDoc, updateDoc, deleteField } = await import(
        'firebase/firestore'
      );
      const { firestore } = await import('../auth/firebase');
      const state: Record<string, unknown> = {
        scorerUids: Array.isArray(data.scorerUids)
          ? data.scorerUids.filter(
              (entry): entry is string => typeof entry === 'string',
            )
          : [],
      };
      if (typeof data.activeScorerUid === 'string') {
        state.activeScorerUid = data.activeScorerUid;
        const claimedMs =
          typeof data.activeScorerClaimedAt === 'string'
            ? Date.parse(data.activeScorerClaimedAt)
            : NaN;
        if (Number.isFinite(claimedMs)) {
          state.activeScorerClaimedAt = claimedMs;
        }
      }
      await setDoc(
        doc(firestore, 'matches', matchId, 'sharing', 'state'),
        state,
        { merge: true },
      );
      await updateDoc(doc(firestore, 'matches', matchId), {
        scorerUids: deleteField(),
        activeScorerUid: deleteField(),
        activeScorerClaimedAt: deleteField(),
      });
    } catch {
      // Best effort — retried by the next pull / sharing op.
    }
  }

  /**
   * Wave R2: converges a local record's SHARING FIELDS onto a
   * fetched sharing/state subdocument, outside the match
   * document's updatedAt LWW. This step is load-bearing: pre-R2
   * the sharing op restamped the match document's updatedAt,
   * which is what made every pull re-read the sharing fields;
   * subdocument writes no longer move the match document at
   * all, so without convergence a claim take or list change
   * would never reach devices that already hold the match
   * until the next ball was scored. Sharing state has its own
   * channel and its own truth (the subdocument); content keeps
   * the LWW. Skipped while the record has unsynced local
   * changes — a queued sharing op carries its own snapshot
   * and must not have the local record reverted under it.
   * Bookkeeping only: never throws, never queues an op, never
   * touches updatedAt or syncStatus.
   */
  private static async convergeLocalSharing(
    local: MatchScorecard,
    state: Record<string, unknown>,
  ): Promise<void> {
    try {
      if (await this.hasUnsyncedLocalChanges(local.id, local.syncStatus)) {
        return;
      }
      const probe = {} as MatchScorecard;
      applySharingState(probe, state);
      const sameList =
        JSON.stringify(probe.scorerUids ?? []) ===
        JSON.stringify(local.scorerUids ?? []);
      if (
        sameList &&
        (probe.activeScorerUid ?? null) === (local.activeScorerUid ?? null) &&
        (probe.activeScorerClaimedAt ?? null) ===
          (local.activeScorerClaimedAt ?? null)
      ) {
        return;
      }
      await db.matches.update(local.id, {
        scorerUids: probe.scorerUids,
        activeScorerUid: probe.activeScorerUid,
        activeScorerClaimedAt: probe.activeScorerClaimedAt,
      });
    } catch {
      // Convergence is bookkeeping; the next pull retries it.
    }
  }

  /**
   * Phase B2 (offline-first programme): the pull-path intake
   * gate. Every record a pull is about to install is run
   * through the same structural validators as the backup-import
   * path (plus oversize / foreign-uid checks — see
   * backupRecords.validatePulledRecord). A rejected record is
   * QUARANTINED: skipped for this pull, reported, and any local
   * copy is left exactly as it was, so validation can never
   * cause data loss. Returns true when the record may proceed.
   */
  /**
   * Production Readiness 2026-12-16 (B6): the container id (the
   * Firestore document id / Supabase row id the query actually
   * addressed) must equal the embedded record id. A mismatch is
   * a forged or corrupted document that would install under an
   * id its container never vouched for — quarantine it.
   */
  private static pulledIdMatches(
    containerId: unknown,
    embeddedId: unknown,
    tag: string,
  ): boolean {
    if (
      typeof containerId === 'string' &&
      containerId !== '' &&
      containerId === embeddedId
    ) {
      return true;
    }
    reportError(
      new Error(
        `Pulled record quarantined (id-mismatch: container ${String(containerId)} vs embedded ${String(embeddedId)})`,
      ),
      `SyncEngine.pull.validation.${tag}`,
    );
    return false;
  }

  private static acceptPulledRecord(
    kind: PulledRecordKind,
    record: unknown,
    expectedUid: string | undefined,
    tag: string,
  ): boolean {
    const verdict = validatePulledRecord(kind, record, expectedUid);
    if (verdict.ok) return true;
    reportError(
      new Error(`Pulled ${kind} record quarantined (${verdict.reason})`),
      `SyncEngine.pull.validation.${tag}`,
    );
    return false;
  }

  /**
   * Phase B2: the event-batch companion gate — the resolved
   * event list for one match is validated as a unit before the
   * match (and its log) may be installed; a corrupt batch
   * quarantines the whole match for this pull rather than
   * installing a partial log or deleting local events against
   * a corrupt remote list.
   */
  private static acceptPulledEvents(
    events: unknown,
    matchId: string,
    tag: string,
  ): boolean {
    const verdict = validatePulledEvents(events, matchId);
    if (verdict.ok) return true;
    reportError(
      new Error(`Pulled event batch quarantined for match ${matchId} (${verdict.reason})`),
      `SyncEngine.pull.validation.${tag}`,
    );
    return false;
  }

  // ─── Phase B3: cursor-paginated pulls ─────────────────────
  // Every pull section below used to read the caller's FULL
  // remote collection on every sync cycle; the per-record
  // stamp checks skipped processing but never the reads (the
  // main long-term Spark read-cost exposure — Phase A gap 1).
  // A section now persists a cursor in app_metadata: the
  // highest record stamp a COMPLETED section pass has seen.
  // The next pass queries only records stamped inside an
  // overlap window behind the cursor (the window absorbs
  // cross-device clock skew and records that share the
  // cursor's exact stamp; re-read window records are
  // idempotent no-ops under the existing LWW/conflict logic).
  // The cursor advances ONLY at the end of a section pass
  // whose processing loop completed without throwing — a
  // mid-batch failure freezes it, so the next cycle re-reads
  // the window and no update is lost. B2-quarantined records
  // count as processed: quarantine is a terminal per-record
  // verdict (the record can only become valid by being
  // rewritten, which restamps it back into the window).
  //
  // The legacy FULL pull remains the fallback — and runs —
  // when there is no usable cursor: first sync, a different
  // uid (account switch), a cursor that predates the D-4
  // Clear-Database tombstone (the post-wipe pull must see
  // every cloud record so pre-clear records are tombstone-
  // deleted, never silently skipped), the periodic
  // reconciliation (weekly / every 200 cycles — catches
  // stamp-less records and anything a window cannot see), or
  // a failed cursor query (e.g. the composite index not yet
  // deployed — see firestore.indexes.json; the fallback keeps
  // pulls working at the old cost until it lands).
  //
  // Deletions: remote deletes are hard deletes with no
  // tombstone documents, exactly as before this phase — a
  // cursor pass cannot see them and neither could a full one;
  // deletion semantics are unchanged (D-4/D-7 suppression
  // still gates every restore, in cursor and full passes
  // alike, and the reconciliation pass re-runs the same
  // full-collection processing the engine has always done).
  private static readonly PULL_CURSOR_KEY_PREFIX = 'pull_cursor_v1:';
  /** Clock-skew overlap re-read behind the cursor. */
  private static readonly PULL_CURSOR_OVERLAP_MS = 120_000;
  /** Periodic full-reconciliation cadence (see above). */
  private static readonly PULL_RECONCILE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
  private static readonly PULL_RECONCILE_MAX_CYCLES = 200;

  /** First parseable stamp candidate as epoch-ms (0 when none). */
  private static pullStampMs(...candidates: unknown[]): number {
    for (const candidate of candidates) {
      if (typeof candidate === 'string') {
        const ms = Date.parse(candidate);
        if (Number.isFinite(ms)) return ms;
      } else if (typeof candidate === 'number' && Number.isFinite(candidate)) {
        return candidate;
      }
    }
    return 0;
  }

  private static async readPullCursor(
    scope: string,
    uid: string,
    clearedAtMs: number | null,
  ): Promise<{ stampMs: number; fullPullAtMs: number; cyclesSinceFull: number } | null> {
    try {
      const row = await db.app_metadata.get(`${this.PULL_CURSOR_KEY_PREFIX}${scope}`);
      const v = row?.value as
        | { uid?: unknown; stampMs?: unknown; atMs?: unknown; fullPullAtMs?: unknown; cyclesSinceFull?: unknown }
        | undefined;
      if (!v || v.uid !== uid || typeof v.stampMs !== 'number') return null;
      // D-4: a cursor advanced before a Clear Database wipe
      // must not survive it (the wipe clears the entity tables
      // and sync_meta but deliberately keeps app_metadata).
      if (clearedAtMs != null && typeof v.atMs === 'number' && v.atMs <= clearedAtMs) {
        return null;
      }
      if (
        typeof v.fullPullAtMs === 'number' &&
        Date.now() - v.fullPullAtMs > this.PULL_RECONCILE_MAX_AGE_MS
      ) {
        return null;
      }
      if (
        typeof v.cyclesSinceFull === 'number' &&
        v.cyclesSinceFull >= this.PULL_RECONCILE_MAX_CYCLES
      ) {
        return null;
      }
      return {
        // B8: repair a poisoned future cursor on read — a forged
        // or clock-skewed record stamp must not push the window
        // bound past every real record until reconciliation.
        stampMs: Math.min(
          v.stampMs,
          Date.now() + this.PULL_CURSOR_OVERLAP_MS,
        ),
        fullPullAtMs: typeof v.fullPullAtMs === 'number' ? v.fullPullAtMs : 0,
        cyclesSinceFull: typeof v.cyclesSinceFull === 'number' ? v.cyclesSinceFull : 0,
      };
    } catch {
      return null;
    }
  }

  private static async writePullCursor(
    scope: string,
    uid: string,
    prev: { stampMs: number; fullPullAtMs: number; cyclesSinceFull: number } | null,
    maxStampMs: number,
    wasFullPull: boolean,
  ): Promise<void> {
    try {
      const now = Date.now();
      await db.app_metadata.put({
        key: `${this.PULL_CURSOR_KEY_PREFIX}${scope}`,
        value: {
          uid,
          // B8: clamp the advance to now + overlap (see read).
          stampMs: Math.min(
            Math.max(prev?.stampMs ?? 0, maxStampMs),
            now + this.PULL_CURSOR_OVERLAP_MS,
          ),
          atMs: now,
          fullPullAtMs: wasFullPull ? now : (prev?.fullPullAtMs ?? now),
          cyclesSinceFull: wasFullPull ? 0 : (prev?.cyclesSinceFull ?? 0) + 1,
        },
        updatedAt: new Date(now).toISOString(),
      });
    } catch {
      // Bookkeeping only: a lost cursor write costs one full
      // pull next cycle, never correctness.
    }
  }

  /** ISO lower bound of the cursor overlap window. */
  private static pullWindowBoundIso(stampMs: number): string {
    return new Date(Math.max(0, stampMs - this.PULL_CURSOR_OVERLAP_MS)).toISOString();
  }

  /**
   * Pulls remote changes and performs non-destructive conflict branching, strictly scoped to the authenticated user.
   */
  private static async pullRemoteChanges(session: AuthenticatedSession): Promise<void> {
    try {
      // D-4: snapshot the Clear Database tombstone once per pull.
      // B1: scoped to THIS session's uid; canDelete false for a
      // legacy unscoped marker.
      const tombstone = this.readDbClearedTombstone(session.uid);
      const clearedAtMs = tombstone?.ms ?? null;
      const tombstoneCanDelete = tombstone?.canDelete ?? false;
      // 1. Pull matches from Cloud Firestore (for Firebase-authenticated sessions)
      if (session.provider === 'firebase' && checkFirebaseConfigured()) {
        try {
          const { collection, query: fsQuery, where: fsWhere, getDocs } = await import('firebase/firestore');
          const { firestore } = await import('../auth/firebase');
          // Phase B3: cursor-window query when a usable cursor
          // exists; the legacy full-collection query otherwise
          // (and as the fallback if the window query fails).
          const fsMatchCursor = await this.readPullCursor('fs-matches', session.uid, clearedAtMs);
          let fsMatchFullPull = !fsMatchCursor;
          let snap;
          if (fsMatchCursor) {
            try {
              snap = await getDocs(
                fsQuery(
                  collection(firestore, 'matches'),
                  fsWhere('userId', '==', session.uid),
                  fsWhere('updatedAt', '>=', this.pullWindowBoundIso(fsMatchCursor.stampMs)),
                ),
              );
            } catch {
              snap = await getDocs(
                fsQuery(collection(firestore, 'matches'), fsWhere('userId', '==', session.uid)),
              );
              fsMatchFullPull = true;
            }
          } else {
            snap = await getDocs(
              fsQuery(collection(firestore, 'matches'), fsWhere('userId', '==', session.uid)),
            );
          }
          let fsMatchMaxStampMs = 0;

          for (const docSnap of snap.docs) {
            const data = docSnap.data();
            const remoteScorecard: MatchScorecard = data.scorecard_data || data;
            const docStampMs = this.pullStampMs(
              data?.updatedAt,
              remoteScorecard?.updatedAt,
              remoteScorecard?.createdAt,
            );
            if (docStampMs > fsMatchMaxStampMs) fsMatchMaxStampMs = docStampMs;
            if (!remoteScorecard?.id) continue;
            if (!this.pulledIdMatches(docSnap.id, remoteScorecard.id, 'firestore-match-id')) continue;
            // Phase B2: quarantine a malformed / foreign /
            // oversized scorecard before anything is installed.
            // Checked BEFORE the userId stamp below, so a
            // scorecard claiming another owner's uid is caught
            // as foreign rather than silently re-stamped.
            if (!this.acceptPulledRecord('match', remoteScorecard, session.uid, 'firestore-match')) continue;
            remoteScorecard.userId = session.uid;
            // Wave R2: the sharing/state SUBDOCUMENT is the
            // sharing truth (applySharingState). When it does
            // not exist, fall back to a pre-migration document's
            // top-level fields — and migrate on sight: this is
            // the owner's pull, the one place the migration's
            // owner-only writes are guaranteed an owner session.
            const sharingState = await this.fetchSharingState(remoteScorecard.id);
            if (sharingState) {
              applySharingState(remoteScorecard, sharingState);
            } else {
              applyCloudSharingFields(remoteScorecard, data);
              if (hasLegacyTopLevelSharing(data)) {
                await this.migrateLegacySharing(remoteScorecard.id, data);
              }
            }

            // Wave Y2 dual-read: the match's events come from
            // its eventChunks when they exist (authoritative),
            // else from the document's embedded list (pre-Y2
            // documents). Resolved once here; every branch
            // below installs the same list. When chunks win,
            // resolveCloudMatchEvents also strips the stale
            // embedded copy off the scorecard, so the record
            // restored below never carries a superseded log.
            const remoteEvents = await this.resolveCloudMatchEvents(
              remoteScorecard.id,
              data,
              remoteScorecard,
            );

            // Phase B2: the resolved event batch is validated
            // as a unit — a corrupt batch quarantines the whole
            // match for this pull (no scorecard install, no
            // event install, no stale-event deletion).
            if (!this.acceptPulledEvents(remoteEvents, remoteScorecard.id, 'firestore-match-events')) continue;

            const local = await db.matches.get(remoteScorecard.id);

            if (!local) {
              // D-4/D-7: never resurrect a deliberately deleted
              // record (Clear Database tombstone / queued DELETE).
              if (await this.shouldSuppressCloudRestore({
                deleteOperationType: 'DELETE_MATCH',
                entityId: remoteScorecard.id,
                remoteUpdatedAt: data.updatedAt || remoteScorecard.updatedAt || remoteScorecard.createdAt,
                clearedAtMs,
                // B1: never tombstone-delete a shared match.
                allowTombstoneDelete:
                  tombstoneCanDelete &&
                  !(remoteScorecard.scorerUids && remoteScorecard.scorerUids.length > 0),
              })) continue;
              // New match from cloud -> restore into local database
              remoteScorecard.syncStatus = 'SYNCED';
              await db.matches.put(remoteScorecard);

              await this.applyRemoteMatchEvents(remoteScorecard.id, remoteEvents);
              continue;
            }

            const localUpdated = new Date(local.updatedAt || local.createdAt).getTime();
            const remoteUpdated = new Date(data.updatedAt || remoteScorecard.updatedAt || remoteScorecard.createdAt).getTime();

            // Check if there are unsynchronized local changes
            // (PENDING or FAILED ops — P3-M3 — or a record itself
            // flagged PENDING/CONFLICT)
            const hasPendingLocalOps = await this.hasUnsyncedLocalChanges(local.id, local.syncStatus);

            if (remoteUpdated > localUpdated) {
              if (hasPendingLocalOps) {
                // CONFLICT DETECTED: Non-destructive branching
                // (branch id reused across pulls — P3-M6). D-1:
                // the branch snapshots the local event log too.
                const conflictBranchId = await this.conflictBranchIdFor(db.matches, local.id);
                await this.preserveLocalMatchBranch(local, conflictBranchId);

                // Authoritative remote applied to primary ID
                remoteScorecard.syncStatus = 'SYNCED';
                await db.matches.put(remoteScorecard);
                await this.applyRemoteMatchEvents(remoteScorecard.id, remoteEvents);
              } else {
                // Clean remote update
                remoteScorecard.syncStatus = 'SYNCED';
                await db.matches.put(remoteScorecard);
                await this.applyRemoteMatchEvents(remoteScorecard.id, remoteEvents);
              }
            } else if (localUpdated > remoteUpdated && !hasPendingLocalOps) {
              // Local is newer and cleanly synced -> update cloud
              await this.executeRemoteOperation({
                clientOpId: `op_pull_push_${Date.now()}_${randomIdToken()}`,
                operationType: 'UPSERT_MATCH',
                entityId: local.id,
                payload: local,
                status: 'PENDING',
                retryCount: 0,
                createdAt: new Date().toISOString(),
              }, session);
            }

            // Wave R2: sharing fields converge from the
            // subdocument regardless of the content LWW above
            // (see convergeLocalSharing). When the LWW just put
            // the remote record, it already carries the state
            // and this compares equal — a no-op.
            if (sharingState) {
              await this.convergeLocalSharing(local, sharingState);
            } else if (!hasLegacyTopLevelSharing(data)) {
              // Bug Hunt 6 BH6-36: the cloud has NO sharing
              // state for this match at all — no subdocument
              // and no legacy top level (a present top level is
              // migrated on sight above instead). A local record
              // that still thinks the match is shared is
              // carrying phantom fields (e.g. a claim whose op
              // the executor dropped because the state it would
              // create is owner-only): converge it onto the
              // EMPTY state through the same guard, which skips
              // records with unsynced local changes — a live
              // queued op keeps its fields until it executes.
              await this.convergeLocalSharing(local, {});
            }
          }
          // Phase B3: the loop completed — advance the cursor.
          // (A throw anywhere above skips this via the catch,
          // freezing the cursor so nothing is lost.)
          await this.writePullCursor(
            'fs-matches',
            session.uid,
            fsMatchCursor,
            fsMatchMaxStampMs,
            fsMatchFullPull,
          );
        } catch (fsMatchPullErr) {
          console.warn('[SyncEngine] Firestore match pull notice:', fsMatchPullErr);
        }
      }

      // 1b. Phase 3.1a, discovery relocated by Wave R2: pull
      // matches shared WITH this user as a listed scorer.
      // Firestore only: it is the rules-enforced backend, and
      // the Supabase matches table has no scorer column to
      // query (shared state rides inside its scorecard_data,
      // but there is no safe server-side filter for it —
      // documented in the Phase 3.1a design note).
      // DISCOVERY (R2): the sharing fields no longer sit on the
      // match document, so the old `matches where scorerUids
      // array-contains uid` query has nothing to bite on. The
      // pull instead runs ONE collection-group query over the
      // `sharing` subcollection — `where scorerUids
      // array-contains uid`, a single-field array-contains
      // exactly like the query it replaces (see the F10 index
      // guard: single-field, automatic index, no composite) —
      // whose hits ARE the sharing states; each hit's parent
      // path names the match, which is then fetched by getDoc
      // (admitted by the subdocument-membership branch of the
      // matches get rule). The merge mirrors the owner pull
      // (updatedAt LWW, conflict branching for unsynced local
      // work) with two deliberate differences: the record keeps
      // the OWNER's uid in userId — never re-stamped to the
      // session user, so list surfaces can badge it as shared
      // and pushes preserve ownership — and a newer LOCAL copy
      // is never pushed back from the pull: a scorer's updates
      // travel only through their queued outbox ops, where the
      // claim model and the P3-H1 provenance hold govern them.
      // Sharing fields additionally converge from the state
      // document regardless of the content LWW
      // (convergeLocalSharing), exactly as in the owner pull.
      if (session.provider === 'firebase' && checkFirebaseConfigured()) {
        try {
          const { collectionGroup, query: fsQuery, where: fsWhere, getDocs, getDoc } = await import('firebase/firestore');
          const { firestore } = await import('../auth/firebase');
          const sharedQ = fsQuery(
            collectionGroup(firestore, 'sharing'),
            fsWhere('scorerUids', 'array-contains', session.uid)
          );
          const sharedSnap = await getDocs(sharedQ);

          for (const stateSnap of sharedSnap.docs) {
            const stateData = stateSnap.data() as Record<string, unknown>;
            // The state document's parent collection is
            // matches/{matchId}/sharing — its parent is the
            // match document reference.
            const matchRef = stateSnap.ref.parent.parent;
            if (!matchRef) continue;
            let matchSnap;
            try {
              matchSnap = await getDoc(matchRef);
            } catch {
              continue;
            }
            if (!matchSnap.exists()) continue;
            const data = matchSnap.data();
            // Own documents (the owner loop above owns them)
            // and ownerless legacy documents are not shares.
            if (!data?.userId || data.userId === session.uid) continue;
            const remoteScorecard: MatchScorecard = data.scorecard_data || data;
            if (!remoteScorecard?.id) continue;
            if (!this.pulledIdMatches(matchSnap.id, remoteScorecard.id, 'firestore-shared-match-id')) continue;
            // Phase B2: same intake gate as the owner pull; the
            // expected owner here is the document's owner
            // (data.userId), not the scorer session.
            if (!this.acceptPulledRecord('match', remoteScorecard, data.userId, 'firestore-shared-match')) continue;
            remoteScorecard.userId = data.userId;
            applySharingState(remoteScorecard, stateData);

            // Wave Y2 dual-read, exactly as in the owner pull:
            // eventChunks when they exist, embedded events for
            // pre-Y2 documents.
            const remoteEvents = await this.resolveCloudMatchEvents(
              remoteScorecard.id,
              data,
              remoteScorecard,
            );

            // Phase B2: corrupt event batch quarantines the
            // shared match for this pull, exactly as in the
            // owner pull.
            if (!this.acceptPulledEvents(remoteEvents, remoteScorecard.id, 'firestore-shared-match-events')) continue;

            const local = await db.matches.get(remoteScorecard.id);

            if (!local) {
              if (await this.shouldSuppressCloudRestore({
                deleteOperationType: 'DELETE_MATCH',
                entityId: remoteScorecard.id,
                remoteUpdatedAt: data.updatedAt || remoteScorecard.updatedAt || remoteScorecard.createdAt,
                clearedAtMs,
                // B1: shared-with-me — suppress locally, never delete the owner's match.
                allowTombstoneDelete: false,
              })) continue;
              remoteScorecard.syncStatus = 'SYNCED';
              await db.matches.put(remoteScorecard);
              await this.applyRemoteMatchEvents(remoteScorecard.id, remoteEvents);
              continue;
            }

            const localUpdated = new Date(local.updatedAt || local.createdAt).getTime();
            const remoteUpdated = new Date(data.updatedAt || remoteScorecard.updatedAt || remoteScorecard.createdAt).getTime();

            if (remoteUpdated > localUpdated) {
              if (await this.hasUnsyncedLocalChanges(local.id, local.syncStatus)) {
                const conflictBranchId = await this.conflictBranchIdFor(db.matches, local.id);
                await this.preserveLocalMatchBranch(local, conflictBranchId);
              }
              remoteScorecard.syncStatus = 'SYNCED';
              await db.matches.put(remoteScorecard);
              await this.applyRemoteMatchEvents(remoteScorecard.id, remoteEvents);
            }
            // Local newer: deliberately no pull-push (see the
            // section header) — the scorer's outbox ops are the
            // only push path for a shared match. Sharing fields
            // still converge from the state document.
            await this.convergeLocalSharing(local, stateData);
          }
        } catch (fsSharedPullErr) {
          console.warn('[SyncEngine] Firestore shared-match pull notice:', fsSharedPullErr);
        }
      }

      // 2. Pull matches from Supabase (if configured)
      if (!isPlaceholderOrEmpty(process.env.NEXT_PUBLIC_SUPABASE_URL)) {
        try {
          const supaClient = getSupabaseClient(session.token);
          // P3-L3: this pull used to be capped at `.limit(50)`,
          // so users with more than 50 Supabase-backed matches
          // silently never pulled the older ones to a new device.
          // Fetch page by page (newest first) until exhausted,
          // bounded at MAX_PULL_RECORDS so a pathological account
          // cannot stall a sync run.
          const PULL_PAGE_SIZE = 200;
          const MAX_PULL_RECORDS = 1000;
          // Phase B3: the paged fetch takes an optional cursor
          // lower bound on updated_at. A failed window fetch
          // (error result or a thrown builder call) retries
          // ONCE as the legacy unbounded fetch; a partial
          // window page set is never processed.
          const sbMatchCursor = await this.readPullCursor('sb-matches', session.uid, clearedAtMs);
          let sbMatchFullPull = !sbMatchCursor;
          const fetchSbMatches = async (
            sinceIso: string | null,
          ): Promise<{ records: any[]; error: any }> => {
            const records: any[] = [];
            let error: any = null;
            for (let offset = 0; offset < MAX_PULL_RECORDS; offset += PULL_PAGE_SIZE) {
              let pageQuery = supaClient
                .from('matches')
                .select('*')
                .order('updated_at', { ascending: false })
                .range(offset, offset + PULL_PAGE_SIZE - 1);

              if (session.uid) {
                pageQuery = pageQuery.eq('user_id', session.uid);
              }
              if (sinceIso) {
                pageQuery = pageQuery.gte('updated_at', sinceIso);
              }

              const { data: pageData, error: pageError } = await pageQuery;
              if (pageError) {
                error = pageError;
                break;
              }
              if (!pageData || pageData.length === 0) break;
              records.push(...pageData);
              if (pageData.length < PULL_PAGE_SIZE) break;
            }
            return { records, error };
          };
          let sbMatchFetch: { records: any[]; error: any };
          try {
            sbMatchFetch = await fetchSbMatches(
              sbMatchCursor ? this.pullWindowBoundIso(sbMatchCursor.stampMs) : null,
            );
          } catch {
            sbMatchFetch = { records: [], error: new Error('Supabase match pull fetch failed') };
          }
          if (sbMatchFetch.error && sbMatchCursor) {
            sbMatchFullPull = true;
            try {
              sbMatchFetch = await fetchSbMatches(null);
            } catch {
              sbMatchFetch = { records: [], error: new Error('Supabase match pull fetch failed') };
            }
          }
          const remoteRecords: any[] = sbMatchFetch.records;
          const pullError: any = sbMatchFetch.error;

          if (!pullError && remoteRecords) {
            let sbMatchMaxStampMs = 0;
            for (const remote of remoteRecords) {
              const rowStampMs = this.pullStampMs(
                remote?.updated_at,
                remote?.scorecard_data?.updatedAt,
                remote?.scorecard_data?.createdAt,
              );
              if (rowStampMs > sbMatchMaxStampMs) sbMatchMaxStampMs = rowStampMs;
              const remoteScorecard: MatchScorecard = remote.scorecard_data || remote;
              if (!remoteScorecard?.id) continue;
              if (!this.pulledIdMatches(remote.id, remoteScorecard.id, 'supabase-match-id')) continue;

              // Phase B2: same intake gates as the Firestore
              // pulls — scorecard first, then the event batch
              // (the same scorecardEvents resolution the apply
              // branches below use).
              if (!this.acceptPulledRecord('match', remoteScorecard, session.uid, 'supabase-match')) continue;
              const pulledEvents =
                scorecardEvents(remote.scorecard_data) || scorecardEvents(remoteScorecard);
              if (!this.acceptPulledEvents(pulledEvents, remoteScorecard.id, 'supabase-match-events')) continue;

              const local = await db.matches.get(remoteScorecard.id);

              if (!local) {
                // D-4/D-7: never resurrect a deliberately
                // deleted record (see Firestore section above).
                if (await this.shouldSuppressCloudRestore({
                  deleteOperationType: 'DELETE_MATCH',
                  entityId: remoteScorecard.id,
                  remoteUpdatedAt: remote.updated_at || remoteScorecard.updatedAt || remoteScorecard.createdAt,
                  clearedAtMs,
                  allowTombstoneDelete:
                    tombstoneCanDelete &&
                    !(remoteScorecard.scorerUids && remoteScorecard.scorerUids.length > 0),
                })) continue;
                remoteScorecard.syncStatus = 'SYNCED';
                await db.matches.put(remoteScorecard);
                await this.applyRemoteMatchEvents(
                  remoteScorecard.id,
                  scorecardEvents(remote.scorecard_data) || scorecardEvents(remoteScorecard)
                );
                continue;
              }

              const localUpdated = new Date(local.updatedAt || local.createdAt).getTime();
              const remoteUpdated = new Date(remote.updated_at || remoteScorecard.updatedAt).getTime();

              // PENDING or FAILED ops count as unsynced (P3-M3)
              const hasPendingLocalOps = await this.hasUnsyncedLocalChanges(local.id, local.syncStatus);

              if (remoteUpdated > localUpdated) {
                const remoteEvents =
                  scorecardEvents(remote.scorecard_data) || scorecardEvents(remoteScorecard);
                if (hasPendingLocalOps) {
                  // Branch id reused across pulls (P3-M6). D-1:
                  // the branch snapshots the local event log too.
                  const conflictBranchId = await this.conflictBranchIdFor(db.matches, local.id);
                  await this.preserveLocalMatchBranch(local, conflictBranchId);
                  remoteScorecard.syncStatus = 'SYNCED';
                  await db.matches.put(remoteScorecard);
                  await this.applyRemoteMatchEvents(remoteScorecard.id, remoteEvents);
                } else {
                  remoteScorecard.syncStatus = 'SYNCED';
                  await db.matches.put(remoteScorecard);
                  await this.applyRemoteMatchEvents(remoteScorecard.id, remoteEvents);
                }
              } else if (localUpdated > remoteUpdated && !hasPendingLocalOps) {
                await this.executeRemoteOperation({
                  clientOpId: `op_pull_push_${Date.now()}_${randomIdToken()}`,
                  operationType: 'UPSERT_MATCH',
                  entityId: local.id,
                  payload: local,
                  status: 'PENDING',
                  retryCount: 0,
                  createdAt: new Date().toISOString(),
                }, session);
              }
            }
            // Phase B3: processing completed — advance the
            // cursor (a throw above skips this via the catch).
            await this.writePullCursor(
              'sb-matches',
              session.uid,
              sbMatchCursor,
              sbMatchMaxStampMs,
              sbMatchFullPull,
            );
          }
        } catch (supaMatchPullErr) {
          console.warn('[SyncEngine] Supabase match pull notice:', supaMatchPullErr);
        }
      }

      // 3. Pull teams from Cloud Firestore
      if (session.provider === 'firebase' && checkFirebaseConfigured()) {
        try {
          const { collection, query: fsQuery, where: fsWhere, getDocs } = await import('firebase/firestore');
          const { firestore } = await import('../auth/firebase');
          // Phase B3: cursor-window query with full-pull
          // fallback (see the matches section for the pattern).
          const fsTeamCursor = await this.readPullCursor('fs-teams', session.uid, clearedAtMs);
          let fsTeamFullPull = !fsTeamCursor;
          let snap;
          if (fsTeamCursor) {
            try {
              snap = await getDocs(
                fsQuery(
                  collection(firestore, 'teams'),
                  fsWhere('userId', '==', session.uid),
                  fsWhere('updatedAt', '>=', this.pullWindowBoundIso(fsTeamCursor.stampMs)),
                ),
              );
            } catch {
              snap = await getDocs(
                fsQuery(collection(firestore, 'teams'), fsWhere('userId', '==', session.uid)),
              );
              fsTeamFullPull = true;
            }
          } else {
            snap = await getDocs(
              fsQuery(collection(firestore, 'teams'), fsWhere('userId', '==', session.uid)),
            );
          }
          let fsTeamMaxStampMs = 0;
          for (const docSnap of snap.docs) {
            const remoteTeam = docSnap.data() as SavedTeam;
            const docStampMs = this.pullStampMs(remoteTeam?.updatedAt, remoteTeam?.createdAt);
            if (docStampMs > fsTeamMaxStampMs) fsTeamMaxStampMs = docStampMs;
            if (!remoteTeam?.id) continue;
            if (!this.pulledIdMatches(docSnap.id, remoteTeam.id, 'firestore-team-id')) continue;
            // Phase B2: quarantine a malformed / foreign /
            // oversized team document before normalisation and
            // install (the P3-M1 normaliser below assumes a
            // structurally plausible record).
            if (!this.acceptPulledRecord('team', remoteTeam, session.uid, 'firestore-team')) continue;
            const local = await db.teams.get(remoteTeam.id);
            // P3-M1: normalise players exactly like every other
            // intake (Supabase pull, Drive, file import, Dexie v4
            // upgrade). This path used to put the raw document,
            // so a legacy string-player team from Firestore landed
            // in Dexie violating the TeamPlayer[] invariant.
            const teamObj: SavedTeam = {
              ...remoteTeam,
              players: normalizeTeamPlayers(remoteTeam.players, local?.players),
              syncStatus: 'SYNCED',
            };
            if (!local) {
              // D-4/D-7: never resurrect a deliberately deleted record.
              if (await this.shouldSuppressCloudRestore({
                deleteOperationType: 'DELETE_TEAM',
                entityId: remoteTeam.id,
                remoteUpdatedAt: remoteTeam.updatedAt || remoteTeam.createdAt,
                clearedAtMs,
                allowTombstoneDelete: tombstoneCanDelete,
              })) continue;
              await db.teams.put(teamObj);
            } else {
              const localUpdated = new Date(local.updatedAt || local.createdAt).getTime();
              const remoteUpdated = new Date(remoteTeam.updatedAt || remoteTeam.createdAt).getTime();
              if (remoteUpdated >= localUpdated) {
                // P3-H3: never blindly overwrite unsynced local
                // work — preserve it as a conflict branch first
                // (the same protection matches get), then take
                // the remote as primary.
                if (await this.hasUnsyncedLocalChanges(local.id, local.syncStatus)) {
                  const branchId = await this.conflictBranchIdFor(db.teams, local.id);
                  await db.teams.put({
                    ...local,
                    id: branchId,
                    name: `${local.name} (Local Conflict)`,
                    syncStatus: 'CONFLICT',
                  });
                }
                await db.teams.put(teamObj);
              }
            }
          }
          // Phase B3: loop completed — advance the cursor.
          await this.writePullCursor(
            'fs-teams',
            session.uid,
            fsTeamCursor,
            fsTeamMaxStampMs,
            fsTeamFullPull,
          );
        } catch (fsPullErr) {
          console.warn('[SyncEngine] Firestore team pull notice:', fsPullErr);
        }
      }

      // 4. Pull teams from Supabase if configured
      if (!isPlaceholderOrEmpty(process.env.NEXT_PUBLIC_SUPABASE_URL)) {
        try {
          const supaClient = getSupabaseClient(session.token);
          // Phase B3: cursor lower bound on updated_at with a
          // legacy unbounded retry on any window-fetch failure.
          const sbTeamCursor = await this.readPullCursor('sb-teams', session.uid, clearedAtMs);
          let sbTeamFullPull = !sbTeamCursor;
          const fetchSbTeams = async (sinceIso: string | null) => {
            let teamQuery = supaClient.from('teams').select('*');
            if (session.uid) teamQuery = teamQuery.eq('user_id', session.uid);
            if (sinceIso) teamQuery = teamQuery.gte('updated_at', sinceIso);
            return teamQuery;
          };
          let teamResult: any;
          try {
            teamResult = await fetchSbTeams(
              sbTeamCursor ? this.pullWindowBoundIso(sbTeamCursor.stampMs) : null,
            );
          } catch {
            teamResult = { data: null, error: new Error('Supabase team pull fetch failed') };
          }
          if (teamResult.error && sbTeamCursor) {
            sbTeamFullPull = true;
            try {
              teamResult = await fetchSbTeams(null);
            } catch {
              teamResult = { data: null, error: new Error('Supabase team pull fetch failed') };
            }
          }
          const { data: remoteTeams, error: teamErr } = teamResult;
          if (!teamErr && remoteTeams) {
            let sbTeamMaxStampMs = 0;
            for (const rt of remoteTeams) {
              const rowStampMs = this.pullStampMs(rt?.updated_at, rt?.created_at);
              if (rowStampMs > sbTeamMaxStampMs) sbTeamMaxStampMs = rowStampMs;
              if (!rt?.id) continue;
              const local = await db.teams.get(rt.id);
              const teamObj: SavedTeam = {
                id: rt.id,
                userId: rt.user_id,
                name: rt.name,
                captain: rt.captain || '',
                manager: rt.manager || '',
                // F9-β2: storage is object-form now. Normalise the
                // remote list, preserving LOCAL ids by name match so a
                // legacy string-writer can never orphan identities.
                players: normalizeTeamPlayers(rt.players, local?.players),
                createdAt: rt.created_at || rt.updated_at || new Date().toISOString(),
                updatedAt: rt.updated_at || new Date().toISOString(),
                syncStatus: 'SYNCED',
              };
              // Phase B2: the constructed record passes the
              // same intake gate before it can be installed —
              // a malformed row (e.g. a non-string name) is
              // quarantined, never written raw into Dexie.
              if (!this.acceptPulledRecord('team', teamObj, session.uid, 'supabase-team')) continue;
              if (!local) {
                // D-4/D-7: never resurrect a deliberately deleted record.
                if (await this.shouldSuppressCloudRestore({
                  deleteOperationType: 'DELETE_TEAM',
                  entityId: rt.id,
                  remoteUpdatedAt: rt.updated_at || rt.created_at,
                  clearedAtMs,
                  allowTombstoneDelete: tombstoneCanDelete,
                })) continue;
                await db.teams.put(teamObj);
              } else {
                const localUpdated = new Date(local.updatedAt || local.createdAt).getTime();
                const remoteUpdated = new Date(rt.updated_at || teamObj.updatedAt).getTime();
                if (remoteUpdated >= localUpdated) {
                  // P3-H3: preserve unsynced local work as a
                  // conflict branch before taking the remote.
                  if (await this.hasUnsyncedLocalChanges(local.id, local.syncStatus)) {
                    const branchId = await this.conflictBranchIdFor(db.teams, local.id);
                    await db.teams.put({
                      ...local,
                      id: branchId,
                      name: `${local.name} (Local Conflict)`,
                      syncStatus: 'CONFLICT',
                    });
                  }
                  await db.teams.put(teamObj);
                }
              }
            }
            // Phase B3: loop completed — advance the cursor.
            await this.writePullCursor(
              'sb-teams',
              session.uid,
              sbTeamCursor,
              sbTeamMaxStampMs,
              sbTeamFullPull,
            );
          }
        } catch (supaPullErr) {
          console.warn('[SyncEngine] Supabase team pull notice:', supaPullErr);
        }
      }

      // 5. Pull tournaments from Cloud Firestore
      if (session.provider === 'firebase' && checkFirebaseConfigured()) {
        try {
          const { collection, query: fsQuery, where: fsWhere, getDocs } = await import('firebase/firestore');
          const { firestore } = await import('../auth/firebase');
          // Phase B3: cursor-window query with full-pull fallback.
          const fsTourneyCursor = await this.readPullCursor('fs-tournaments', session.uid, clearedAtMs);
          let fsTourneyFullPull = !fsTourneyCursor;
          let snap;
          if (fsTourneyCursor) {
            try {
              snap = await getDocs(
                fsQuery(
                  collection(firestore, 'tournaments'),
                  fsWhere('userId', '==', session.uid),
                  fsWhere('updatedAt', '>=', this.pullWindowBoundIso(fsTourneyCursor.stampMs)),
                ),
              );
            } catch {
              snap = await getDocs(
                fsQuery(collection(firestore, 'tournaments'), fsWhere('userId', '==', session.uid)),
              );
              fsTourneyFullPull = true;
            }
          } else {
            snap = await getDocs(
              fsQuery(collection(firestore, 'tournaments'), fsWhere('userId', '==', session.uid)),
            );
          }
          let fsTourneyMaxStampMs = 0;
          for (const docSnap of snap.docs) {
            const remoteTourney = docSnap.data() as Tournament;
            const docStampMs = this.pullStampMs(remoteTourney?.updatedAt, remoteTourney?.createdAt);
            if (docStampMs > fsTourneyMaxStampMs) fsTourneyMaxStampMs = docStampMs;
            if (!remoteTourney?.id) continue;
            if (!this.pulledIdMatches(docSnap.id, remoteTourney.id, 'firestore-tournament-id')) continue;
            // Phase B2: quarantine a malformed / foreign /
            // oversized tournament document before install.
            if (!this.acceptPulledRecord('tournament', remoteTourney, session.uid, 'firestore-tournament')) continue;
            const local = await db.tournaments.get(remoteTourney.id);
            if (!local) {
              // D-4/D-7: never resurrect a deliberately deleted record.
              if (await this.shouldSuppressCloudRestore({
                deleteOperationType: 'DELETE_TOURNAMENT',
                entityId: remoteTourney.id,
                remoteUpdatedAt: remoteTourney.updatedAt || remoteTourney.createdAt,
                clearedAtMs,
                allowTombstoneDelete: tombstoneCanDelete,
              })) continue;
              await db.tournaments.put({ ...remoteTourney, syncStatus: 'SYNCED' });
            } else {
              const localUpdated = new Date(local.updatedAt || local.createdAt).getTime();
              const remoteUpdated = new Date(remoteTourney.updatedAt || remoteTourney.createdAt).getTime();
              if (remoteUpdated >= localUpdated) {
                // P3-H3: preserve unsynced local work as a
                // conflict branch before taking the remote.
                if (await this.hasUnsyncedLocalChanges(local.id, local.syncStatus)) {
                  const branchId = await this.conflictBranchIdFor(db.tournaments, local.id);
                  const branch: Tournament = {
                    ...local,
                    id: branchId,
                    name: `${local.name} (Local Conflict)`,
                  };
                  // Tournament's syncStatus union predates
                  // conflict branches; matches/teams carry
                  // 'CONFLICT' in theirs. Set it structurally.
                  (branch as { syncStatus?: string }).syncStatus = 'CONFLICT';
                  await db.tournaments.put(branch);
                }
                // Tournament Centre (2026-12-14 audit): the
                // Firestore tournament payload has no publicPage
                // field (rules hasOnly forbids it), so installing
                // the remote copy wholesale flipped the Public
                // Page switch OFF and orphaned the public doc.
                // publicPage is device-local state: preserve it.
                await db.tournaments.put({
                  ...remoteTourney,
                  ...(local.publicPage !== undefined
                    ? { publicPage: local.publicPage }
                    : {}),
                  syncStatus: 'SYNCED',
                });
              }
            }
          }
          // Phase B3: loop completed — advance the cursor.
          await this.writePullCursor(
            'fs-tournaments',
            session.uid,
            fsTourneyCursor,
            fsTourneyMaxStampMs,
            fsTourneyFullPull,
          );
        } catch (fsPullErr) {
          console.warn('[SyncEngine] Firestore tournament pull notice:', fsPullErr);
        }
      }

      // 6. Pull tournaments from Supabase if configured
      if (!isPlaceholderOrEmpty(process.env.NEXT_PUBLIC_SUPABASE_URL)) {
        try {
          const supaClient = getSupabaseClient(session.token);
          // Phase B3: cursor lower bound on updated_at with a
          // legacy unbounded retry on any window-fetch failure.
          const sbTourneyCursor = await this.readPullCursor('sb-tournaments', session.uid, clearedAtMs);
          let sbTourneyFullPull = !sbTourneyCursor;
          const fetchSbTourneys = async (sinceIso: string | null) => {
            let tourneyQuery = supaClient.from('tournaments').select('*');
            if (session.uid) tourneyQuery = tourneyQuery.eq('user_id', session.uid);
            if (sinceIso) tourneyQuery = tourneyQuery.gte('updated_at', sinceIso);
            return tourneyQuery;
          };
          let tourneyResult: any;
          try {
            tourneyResult = await fetchSbTourneys(
              sbTourneyCursor ? this.pullWindowBoundIso(sbTourneyCursor.stampMs) : null,
            );
          } catch {
            tourneyResult = { data: null, error: new Error('Supabase tournament pull fetch failed') };
          }
          if (tourneyResult.error && sbTourneyCursor) {
            sbTourneyFullPull = true;
            try {
              tourneyResult = await fetchSbTourneys(null);
            } catch {
              tourneyResult = { data: null, error: new Error('Supabase tournament pull fetch failed') };
            }
          }
          const { data: remoteTourneys, error: tourneyErr } = tourneyResult;
          if (!tourneyErr && remoteTourneys) {
            let sbTourneyMaxStampMs = 0;
            for (const rt of remoteTourneys) {
              if (!rt?.id) continue;
              const rowStampMs = this.pullStampMs(
                rt?.updated_at,
                rt?.tournament_data?.updatedAt,
                rt?.tournament_data?.createdAt,
                rt?.created_at,
              );
              if (rowStampMs > sbTourneyMaxStampMs) sbTourneyMaxStampMs = rowStampMs;
              const local = await db.tournaments.get(rt.id);
              const tourneyObj: Tournament = rt.tournament_data || {
                id: rt.id,
                userId: rt.user_id,
                name: rt.name,
                format: rt.format,
                teams: [],
                fixtures: [],
                leagueMeetings: 1,
                matchOvers: 20,
                createdAt: rt.created_at || rt.updated_at || new Date().toISOString(),
                updatedAt: rt.updated_at || new Date().toISOString(),
                syncStatus: 'SYNCED',
              };
              tourneyObj.syncStatus = 'SYNCED';
              if (!this.pulledIdMatches(rt.id, tourneyObj.id, 'supabase-tournament-id')) continue;
              // Phase B2: the resolved tournament object
              // (tournament_data or the field-built fallback)
              // passes the same intake gate before install.
              if (!this.acceptPulledRecord('tournament', tourneyObj, session.uid, 'supabase-tournament')) continue;
              if (!local) {
                // D-4/D-7: never resurrect a deliberately deleted record.
                if (await this.shouldSuppressCloudRestore({
                  deleteOperationType: 'DELETE_TOURNAMENT',
                  entityId: rt.id,
                  remoteUpdatedAt: rt.updated_at || tourneyObj.updatedAt || tourneyObj.createdAt,
                  clearedAtMs,
                  allowTombstoneDelete: tombstoneCanDelete,
                })) continue;
                await db.tournaments.put(tourneyObj);
              } else {
                const localUpdated = new Date(local.updatedAt || local.createdAt).getTime();
                const remoteUpdated = new Date(rt.updated_at || tourneyObj.updatedAt || tourneyObj.createdAt).getTime();
                if (remoteUpdated >= localUpdated) {
                  // P3-H3: preserve unsynced local work as a
                  // conflict branch before taking the remote.
                  if (await this.hasUnsyncedLocalChanges(local.id, local.syncStatus)) {
                    const branchId = await this.conflictBranchIdFor(db.tournaments, local.id);
                    const branch: Tournament = {
                      ...local,
                      id: branchId,
                      name: `${local.name} (Local Conflict)`,
                    };
                    (branch as { syncStatus?: string }).syncStatus = 'CONFLICT';
                    await db.tournaments.put(branch);
                  }
                  // Same publicPage preservation as the
                  // Firestore pull above (older Supabase rows
                  // predate the field).
                  if (tourneyObj.publicPage === undefined && local.publicPage !== undefined) {
                    tourneyObj.publicPage = local.publicPage;
                  }
                  await db.tournaments.put(tourneyObj);
                }
              }
            }
            // Phase B3: loop completed — advance the cursor.
            await this.writePullCursor(
              'sb-tournaments',
              session.uid,
              sbTourneyCursor,
              sbTourneyMaxStampMs,
              sbTourneyFullPull,
            );
          }
        } catch (supaPullErr) {
          console.warn('[SyncEngine] Supabase tournament pull notice:', supaPullErr);
        }
      }

      // 7. Pull grounds from Cloud Firestore
      if (session.provider === 'firebase' && checkFirebaseConfigured()) {
        try {
          const { collection, query: fsQuery, where: fsWhere, getDocs } = await import('firebase/firestore');
          const { firestore } = await import('../auth/firebase');
          // Phase B3: cursor-window query with full-pull fallback.
          const fsGroundCursor = await this.readPullCursor('fs-grounds', session.uid, clearedAtMs);
          let fsGroundFullPull = !fsGroundCursor;
          let snap;
          if (fsGroundCursor) {
            try {
              snap = await getDocs(
                fsQuery(
                  collection(firestore, 'grounds'),
                  fsWhere('userId', '==', session.uid),
                  fsWhere('updatedAt', '>=', this.pullWindowBoundIso(fsGroundCursor.stampMs)),
                ),
              );
            } catch {
              snap = await getDocs(
                fsQuery(collection(firestore, 'grounds'), fsWhere('userId', '==', session.uid)),
              );
              fsGroundFullPull = true;
            }
          } else {
            snap = await getDocs(
              fsQuery(collection(firestore, 'grounds'), fsWhere('userId', '==', session.uid)),
            );
          }
          let fsGroundMaxStampMs = 0;
          for (const docSnap of snap.docs) {
            const remoteGround = docSnap.data() as CricketGround;
            const docStampMs = this.pullStampMs(remoteGround?.updatedAt, remoteGround?.createdAt);
            if (docStampMs > fsGroundMaxStampMs) fsGroundMaxStampMs = docStampMs;
            if (!remoteGround?.id) continue;
            if (!this.pulledIdMatches(docSnap.id, remoteGround.id, 'firestore-ground-id')) continue;
            // Phase B2: quarantine a malformed / foreign /
            // oversized ground document before install.
            if (!this.acceptPulledRecord('ground', remoteGround, session.uid, 'firestore-ground')) continue;
            const local = await db.grounds.get(remoteGround.id);
            if (!local) {
              // D-4/D-7: never resurrect a deliberately deleted record.
              if (await this.shouldSuppressCloudRestore({
                deleteOperationType: 'DELETE_GROUND',
                entityId: remoteGround.id,
                remoteUpdatedAt: remoteGround.updatedAt || remoteGround.createdAt,
                clearedAtMs,
                allowTombstoneDelete: tombstoneCanDelete,
              })) continue;
              await db.grounds.put({ ...remoteGround, syncStatus: 'SYNCED' });
            } else {
              const localUpdated = new Date(local.updatedAt || local.createdAt).getTime();
              const remoteUpdated = new Date(remoteGround.updatedAt || remoteGround.createdAt).getTime();
              if (remoteUpdated >= localUpdated) {
                // P3-H3: preserve unsynced local work as a
                // conflict branch before taking the remote.
                if (await this.hasUnsyncedLocalChanges(local.id, local.syncStatus)) {
                  const branchId = await this.conflictBranchIdFor(db.grounds, local.id);
                  const branch: CricketGround = {
                    ...local,
                    id: branchId,
                    name: `${local.name} (Local Conflict)`,
                  };
                  // CricketGround's syncStatus union predates
                  // conflict branches; set 'CONFLICT' structurally
                  // (same note as tournaments above).
                  (branch as { syncStatus?: string }).syncStatus = 'CONFLICT';
                  await db.grounds.put(branch);
                }
                await db.grounds.put({ ...remoteGround, syncStatus: 'SYNCED' });
              }
            }
          }
          // Phase B3: loop completed — advance the cursor.
          await this.writePullCursor(
            'fs-grounds',
            session.uid,
            fsGroundCursor,
            fsGroundMaxStampMs,
            fsGroundFullPull,
          );
        } catch (fsGroundPullErr) {
          console.warn('[SyncEngine] Firestore ground pull notice:', fsGroundPullErr);
        }
      }

      // 8. REMOVED (P3-L1): this section used to apply
      // lastActiveMatchId / theme / language from the remote
      // users document to local app_metadata and localStorage.
      // No code anywhere writes those fields to Firestore, so
      // the pull was dead code — and a hazard: if the fields
      // ever appeared in a user doc (older build, manual edit),
      // every sync would silently override this device's theme
      // and last-active-match pointer with the stale values.
      // Preferences are device-local by design; if cross-device
      // preference sync is ever wanted, it needs a writer side
      // and an explicit design, not a pull-only application.
    } catch (err) {
      console.warn('SyncEngine: Error during remote pull', err);
    }
  }

  /**
   * Schedules a retry with exponential backoff and random jitter.
   */
  private static scheduleRetry(): void {
    if (this.retryAttempt >= this.maxRetries) {
      console.warn('SyncEngine: Max retry attempts reached.');
      this.pendingRetryAfterMs = null;
      return;
    }

    let delay: number;
    if (this.pendingRetryAfterMs != null) {
      // P3-L4: honour the server's Retry-After exactly once.
      delay = this.pendingRetryAfterMs;
      this.pendingRetryAfterMs = null;
    } else {
      // Exponential backoff formula with jitter: min(maxDelay, baseDelay * 2^attempt) + jitter
      const exponential = Math.min(
        this.maxDelayMs,
        this.baseDelayMs * Math.pow(2, this.retryAttempt)
      );
      const jitter = Math.floor(Math.random() * 1000);
      delay = exponential + jitter;
    }

    this.retryAttempt++;

    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.syncNow();
    }, delay);
  }

  // ─── Conflict resolution (pick-a-version) ───────────────────
  // Pulls preserve a record with unsynced local work as a
  // CONFLICT branch copy instead of overwriting it (see
  // conflictBranchIdFor). These helpers surface the branches so
  // the user can pick which version wins. Both operations are
  // fully offline: keep-local only queues an UPSERT, which the
  // normal outbox drains when connectivity returns.

  /** Marker segment in every conflict-branch id. */
  private static readonly CONFLICT_BRANCH_MARKER = '_local_conflict_';
  /** Display suffix the pull adds to a branch copy's name/teamA. */
  private static readonly CONFLICT_NAME_SUFFIX = ' (Local Conflict)';

  private static conflictTable(
    entityType: SyncConflictEntityType
  ): Table<any, string> {
    switch (entityType) {
      case 'match':
        return db.matches;
      case 'team':
        return db.teams;
      case 'tournament':
        return db.tournaments;
      case 'ground':
        return db.grounds;
    }
  }

  private static conflictUpsertType(
    entityType: SyncConflictEntityType
  ): SyncQueueRecord['operationType'] {
    switch (entityType) {
      case 'match':
        return 'UPSERT_MATCH';
      case 'team':
        return 'UPSERT_TEAM';
      case 'tournament':
        return 'UPSERT_TOURNAMENT';
      case 'ground':
        return 'UPSERT_GROUND';
    }
  }

  /** Primary id of a conflict branch: everything before the marker. */
  private static primaryIdFromBranchId(branchId: string): string | null {
    const idx = branchId.lastIndexOf(this.CONFLICT_BRANCH_MARKER);
    if (idx <= 0) return null;
    return branchId.slice(0, idx);
  }

  private static stripConflictSuffix(value: string | undefined): string {
    const name = value ?? '';
    return name.endsWith(this.CONFLICT_NAME_SUFFIX)
      ? name.slice(0, -this.CONFLICT_NAME_SUFFIX.length)
      : name;
  }

  private static conflictDisplayName(
    entityType: SyncConflictEntityType,
    branch: any
  ): string {
    if (entityType === 'match') {
      const teamA = this.stripConflictSuffix(branch.teamA);
      return branch.teamB ? `${teamA} vs ${branch.teamB}` : teamA;
    }
    return this.stripConflictSuffix(branch.name);
  }

  /**
   * Every preserved conflict branch across all four entity
   * types, newest first — what the profile page's
   * SyncConflictsSection renders.
   */
  static async listConflicts(): Promise<SyncConflictItem[]> {
    // Bug Hunt 8 S6: conflicts are account-scoped (+ guest).
    let scopeUid: string | null = null;
    try {
      scopeUid = auth?.currentUser?.uid ?? null;
    } catch {
      scopeUid = null;
    }
    const entityTypes: SyncConflictEntityType[] = [
      'match',
      'team',
      'tournament',
      'ground',
    ];
    const items: SyncConflictItem[] = [];
    for (const entityType of entityTypes) {
      let branches: any[] = [];
      try {
        branches = await this.conflictTable(entityType)
          .filter((record: any) => record?.syncStatus === 'CONFLICT')
          .toArray();
      } catch {
        branches = [];
      }
      for (const branch of branches) {
        if (
          scopeUid &&
          typeof branch?.userId === 'string' &&
          branch.userId &&
          branch.userId !== scopeUid
        ) {
          continue;
        }
        const primaryId =
          typeof branch?.id === 'string'
            ? this.primaryIdFromBranchId(branch.id)
            : null;
        if (!primaryId) continue;
        items.push({
          branchId: branch.id,
          primaryId,
          entityType,
          name: this.conflictDisplayName(entityType, branch),
          updatedAt: branch.updatedAt ?? branch.createdAt ?? null,
        });
      }
    }
    items.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
    return items;
  }

  /**
   * Resolve one conflict branch.
   *
   *  - 'keep-local': the branch's content replaces the primary
   *    record (original id and name restored, syncStatus
   *    'PENDING', fresh updatedAt so the queued upsert and any
   *    later pull comparison treat it as the newest version),
   *    an UPSERT is queued for it, and the branch is deleted.
   *  - 'keep-remote': the primary already holds the cloud
   *    version that won the pull; only the branch is deleted.
   *
   * Returns false for an unknown branch id, a missing branch
   * record, or a write failure — never throws.
   */
  static async resolveConflict(
    branchId: string,
    entityType: SyncConflictEntityType,
    choice: SyncConflictChoice
  ): Promise<boolean> {
    const primaryId = this.primaryIdFromBranchId(branchId);
    if (!primaryId) return false;
    const table = this.conflictTable(entityType);
    try {
      const branch = await table.get(branchId);
      if (!branch) return false;
      // Bug Hunt 8 S6: never resolve another account's branch.
      try {
        const scopeUid = auth?.currentUser?.uid ?? null;
        if (
          scopeUid &&
          typeof branch?.userId === 'string' &&
          branch.userId &&
          branch.userId !== scopeUid
        ) {
          return false;
        }
      } catch {
        /* auth unavailable: legacy behaviour */
      }

      if (choice === 'keep-remote') {
        // Production Readiness 2026-12-16 (B3): cancel the queued
        // UPSERT for the primary record. It carries the local
        // version the user just rejected; left queued it would
        // drain later and overwrite the remote they kept.
        // Owner-scoped like listConflicts (branch owner, else
        // guest rows only) so another account's held op on a
        // shared device is never touched.
        const upsertType = this.conflictUpsertType(entityType);
        const branchOwner =
          typeof branch?.userId === 'string' && branch.userId
            ? branch.userId
            : null;
        const queued = await db.sync_queue
          .where('entityId')
          .equals(primaryId)
          .and(
            (r) =>
              (r.status === 'PENDING' || r.status === 'FAILED') &&
              (r.operationType === upsertType ||
                (entityType === 'match' &&
                  r.operationType === 'UPSERT_MATCH_SHARING')) &&
              (() => {
                const owner = this.opOwnerUid(r);
                return !owner || owner === branchOwner;
              })(),
          )
          .toArray();
        for (const op of queued) {
          await db.sync_queue.delete(op.clientOpId);
        }
        await table.delete(branchId);
        const primary = await table.get(primaryId);
        if (primary && primary.syncStatus === 'PENDING') {
          await table.update(primaryId, { syncStatus: 'SYNCED' });
        }
        await this.notifyListeners();
        return true;
      }

      const restored: any = {
        ...branch,
        id: primaryId,
        syncStatus: 'PENDING',
        updatedAt: new Date().toISOString(),
      };
      // D-1: a match branch may carry its own ball-by-ball log,
      // embedded by the pull when the conflict was created. It
      // is installed into match_events below — NOT persisted on
      // the restored record (locally stored scorecards never
      // carry an events field; the table is the log's home).
      let branchEvents: unknown[] | undefined;
      if (entityType === 'match') {
        restored.teamA = this.stripConflictSuffix(branch.teamA);
        restored.isConflictBranch = false;
        branchEvents = scorecardEvents(branch);
        delete restored.events;
      } else {
        restored.name = this.stripConflictSuffix(branch.name);
      }

      await db.transaction('rw', table, async () => {
        await table.put(restored);
        await table.delete(branchId);
      });

      if (entityType === 'match' && branchEvents && branchEvents.length > 0) {
        // Replace semantics with the same convergence guard as
        // the pull path: the branch's list becomes the primary's
        // complete history (remote events installed by the
        // conflicting pull are removed). Runs BEFORE the UPSERT
        // is queued below, so the op's execution-time event
        // gather can only ever read this restored log — the
        // scorecard and its ball-by-ball history are re-paired
        // atomically from the user's point of view.
        await this.applyRemoteMatchEvents(primaryId, branchEvents);
      }

      const operationType = this.conflictUpsertType(entityType);
      const queued = await this.queueMutation(operationType, restored, primaryId);
      if (!queued) {
        await this.recordQueueFailure(primaryId, operationType);
      }
      await this.notifyListeners();
      return true;
    } catch (err) {
      console.error('SyncEngine: Failed to resolve sync conflict', err);
      return false;
    }
  }

  /**
   * Prunes completed queue items to avoid unbounded IndexedDB growth.
   */
  static async pruneCompletedQueue(): Promise<void> {
    try {
      await db.sync_queue.where('status').equals('SYNCED').delete();
    } catch {
      // Non-critical cleanup
    }
  }
}
