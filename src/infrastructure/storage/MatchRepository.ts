import { db } from '../database/dexie-db';
import { filterToLocalOwner } from '../auth/localOwnerScope';
import { MatchScorecard, DomainEvent, MatchStatus, MatchResultType } from '@/domain/cricket/types';
import { queueMutationSafely } from '../sync/queueMutationSafely';
import { canonicalStringify, fnv1aChecksum } from '../sync/eventChunks';
import { StorageManagerService } from './StorageManagerService';

/**
 * Bug Hunt 6 BH6-08: content fingerprint of one stored/incoming
 * event for the delta-save boundary check — the eventChunks
 * canonical serialization (key-sorted, so field order cannot
 * produce a false mismatch) hashed with the same FNV-1a the
 * chunk checksums use.
 */
function eventBoundaryFingerprint(event: DomainEvent): string {
  return fnv1aChecksum(canonicalStringify(event));
}

/**
 * Bug hunt 2026-11-26 D-H3: deleting a match must also end its
 * public live broadcast. Before this, the live_matches document
 * outlived the match (the score page's toggle was the only
 * unpublish path), so a deleted match stayed publicly watchable
 * until the 6-hour staleness age-out. Fire-and-forget via dynamic
 * import so the repository does not pull Firestore into its
 * static bundle path; LivePublishService queues the delete for
 * retry when it cannot land immediately.
 */
function unpublishDeletedMatch(id: string): void {
  void (async () => {
    try {
      const live = await import('../live/LivePublishService');
      await live.unpublishLiveMatch(id);
      const flags = await import('../live/liveBroadcastFlag');
      flags.clearLiveBroadcastFlagsForMatch(id);
    } catch {
      // Live modules unavailable: the staleness age-out still applies.
    }
  })();
}

/** Lightweight innings projection used by the archive card. */
export interface MatchSummaryInnings {
  team: string;
  totalRuns: number;
  totalWickets: number;
  totalBalls: number;
  oversString: string;
}

/**
 * Lightweight match projection for list surfaces (F1/F8): only the
 * fields the Match Archive card renders or its helpers
 * (winnerTeamOf / chaseEquationFor) read. Dexie cannot project, so
 * the full records are mapped right after `toArray()` and the heavy
 * innings payloads (players, bowlers, logs) are dropped before the
 * result reaches React state.
 */
export interface MatchSummary {
  id: string;
  status: MatchStatus;
  resultType?: MatchResultType;
  createdAt: string;
  updatedAt: string;
  totalOvers: number;
  venue?: string;
  groundId?: string;
  result?: string;
  teamA: string;
  teamB: string;
  winner?: string;
  targetScore: number;
  firstInnings?: MatchSummaryInnings;
  secondInnings?: MatchSummaryInnings;
  // Multi-scorer (Phase 3.1b): the two sharing fields the list
  // surfaces need to badge shared matches (SharedMatchBadge) —
  // carried on the projection so list pages never hold the
  // full scorecard just for a badge.
  userId?: string;
  scorerUids?: string[];
}

export class MatchRepository {
  private static firstSavePersistenceHandled = false;

  /**
   * P5 (D5): once the device holds its first locally-saved match,
   * silently ask the browser to protect the database from
   * automatic eviction. Checked at most until the first match
   * exists; never throws into the save path.
   */
  private static async requestPersistenceAfterFirstSave(): Promise<void> {
    if (this.firstSavePersistenceHandled) return;
    try {
      const count = await db.matches.count();
      if (count >= 1) {
        this.firstSavePersistenceHandled = true;
        await StorageManagerService.requestPersistence().catch(() => {});
      }
    } catch {
      // Silent by design — persistence is best-effort protection.
    }
  }

  /** Quota errors surface from IndexedDB as a DOMException named
   * QuotaExceededError; Dexie may wrap it, so the inner chain and
   * the message are checked too. */
  private static isQuotaError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const e = err as { name?: string; message?: string; inner?: unknown };
    if (e.name === 'QuotaExceededError') return true;
    if (typeof e.message === 'string' && /quota/i.test(e.message)) return true;
    return e.inner ? this.isQuotaError(e.inner) : false;
  }

  /**
   * Wave P (audit #28): StorageManagerService.handleQuotaExhaustion
   * finally has its caller. A save that hits the storage ceiling
   * runs the cleanup (it drops completed SYNCED rows from the sync
   * queue) and retries the write exactly once; any other error —
   * and a second quota failure — propagates exactly as before.
   */
  private static async withQuotaRecovery<T>(op: () => Promise<T>): Promise<T> {
    try {
      return await op();
    } catch (err) {
      if (!this.isQuotaError(err)) throw err;
      await StorageManagerService.handleQuotaExhaustion().catch(() => null);
      return op();
    }
  }

  /**
   * Saves or updates a match scorecard locally inside an atomic IndexedDB transaction,
   * updates the latest active match pointer, and enqueues cloud sync mutation.
   */
  static async saveMatch(scorecard: MatchScorecard): Promise<void> {
    scorecard.updatedAt = new Date().toISOString();
    if (!scorecard.syncStatus || scorecard.syncStatus === 'SYNCED') {
      scorecard.syncStatus = 'PENDING';
    }

    await this.withQuotaRecovery(() => db.transaction('rw', [db.matches, db.app_metadata], async () => {
      await db.matches.put(scorecard);
      if (scorecard.status === 'ONGOING') {
        await db.app_metadata.put({
          key: 'last_active_match_id',
          value: scorecard.id,
          updatedAt: scorecard.updatedAt,
        });
      }
    }));

    // Queue synchronization in the durable outbox. P3-M4: a
    // failed queue write must not be swallowed — the record is
    // already saved as PENDING, and the failure is recorded
    // durably in app_metadata ('sync_queue_error') so it is
    // visible instead of pending forever with no op behind it.
    // D3-1: queueMutationSafely also covers the SyncEngine chunk
    // itself failing to load — it records the failure in the
    // same surface and never throws into this save.
    await queueMutationSafely('UPSERT_MATCH', scorecard, scorecard.id);
    await this.requestPersistenceAfterFirstSave();
  }

  static async updateMatch(scorecard: MatchScorecard): Promise<void> {
    return this.saveMatch(scorecard);
  }

  /**
   * Atomic batch persistence for scorecard and ball-by-ball delta events in one transaction.
   */
  static async saveMatchWithEvents(
    scorecard: MatchScorecard,
    events: DomainEvent[],
    fromIndex: number
  ): Promise<void> {
    scorecard.updatedAt = new Date().toISOString();
    if (!scorecard.syncStatus || scorecard.syncStatus === 'SYNCED') {
      scorecard.syncStatus = 'PENDING';
    }

    await this.withQuotaRecovery(() => db.transaction('rw', [db.matches, db.match_events, db.app_metadata], async () => {
      await db.matches.put(scorecard);
      if (fromIndex === 0 || events.length < fromIndex) {
        await db.match_events.where('matchId').equals(scorecard.id).delete();
        if (events.length > 0) {
          await db.match_events.bulkPut(events);
        }
      } else {
        // Bug Hunt 6 BH6-08: the delta branch trusts that the
        // first `fromIndex` stored events are identical to the
        // incoming log's prefix — but the log is NOT append-only
        // (an in-flight editHistoricalBall rewrites a stored
        // event in place, undo splices). When the tail was
        // rewritten at or beyond the boundary, the old code
        // wrote NOTHING (fromIndex >= events.length) and the
        // stale events persisted — and later synced to other
        // devices as the truth. Verify the boundary before
        // trusting the prefix: the stored event at position
        // fromIndex-1 must be the incoming one, by id AND
        // content fingerprint. Any mismatch (including a
        // shorter stored log) falls back to the full replace
        // above — slower, but never silently stale.
        const storedLog = await db.match_events
          .where('matchId')
          .equals(scorecard.id)
          .sortBy('version');
        const storedBoundary = storedLog[fromIndex - 1];
        const incomingBoundary = events[fromIndex - 1];
        const tailIntact =
          !!storedBoundary &&
          !!incomingBoundary &&
          storedBoundary.eventId === incomingBoundary.eventId &&
          eventBoundaryFingerprint(storedBoundary) ===
            eventBoundaryFingerprint(incomingBoundary);
        if (!tailIntact) {
          await db.match_events.where('matchId').equals(scorecard.id).delete();
          if (events.length > 0) {
            await db.match_events.bulkPut(events);
          }
        } else {
          const deltaEvents = events.slice(fromIndex);
          if (deltaEvents.length > 0) {
            await db.match_events.bulkPut(deltaEvents);
          }
        }
      }
      if (scorecard.status === 'ONGOING') {
        await db.app_metadata.put({
          key: 'last_active_match_id',
          value: scorecard.id,
          updatedAt: scorecard.updatedAt,
        });
      }
    }));

    // P3-M4 + D3-1: surface a failed queue write, never throw
    // for a committed write (see saveMatch).
    await queueMutationSafely('UPSERT_MATCH', scorecard, scorecard.id);
    await this.requestPersistenceAfterFirstSave();
  }

  /**
   * Updates the ground/venue of an existing match record and persists to IndexedDB and sync outbox.
   */
  static async updateMatchVenue(
    matchId: string,
    venue: string,
    groundId?: string
  ): Promise<MatchScorecard | undefined> {
    const match = await db.matches.get(matchId);
    if (!match) return undefined;

    const trimmedVenue = venue.trim();
    match.venue = trimmedVenue;
    if (groundId !== undefined) {
      match.groundId = groundId;
    }
    if (match.advancedSettings) {
      match.advancedSettings.venue = trimmedVenue;
      if (groundId !== undefined) {
        match.advancedSettings.groundId = groundId;
      }
    }
    match.updatedAt = new Date().toISOString();

    await this.saveMatch(match);
    return match;
  }

  static async getMatch(id: string): Promise<MatchScorecard | undefined> {
    return db.matches.get(id);
  }

  static async getAllMatches(): Promise<MatchScorecard[]> {
    const all = await db.matches.orderBy('updatedAt').reverse().toArray();
    return filterToLocalOwner(all);
  }

  /**
   * Archive projection (F1/F8): every match, reduced to the
   * MatchSummary shape so list pages never hold or render the full
   * scorecard payloads. Same ordering as getAllMatches.
   */
  static async getMatchSummaries(): Promise<MatchSummary[]> {
    const all = await filterToLocalOwner(
      await db.matches.orderBy('updatedAt').reverse().toArray(),
    );
    const toInnings = (inn: MatchScorecard['firstInnings']): MatchSummaryInnings | undefined =>
      inn
        ? {
            team: inn.team,
            totalRuns: inn.totalRuns,
            totalWickets: inn.totalWickets,
            totalBalls: inn.totalBalls,
            oversString: inn.oversString,
          }
        : undefined;
    return all.map((m) => ({
      id: m.id,
      status: m.status,
      resultType: m.resultType,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
      totalOvers: m.totalOvers,
      venue: m.venue,
      groundId: m.groundId,
      result: m.result,
      teamA: m.teamA,
      teamB: m.teamB,
      winner: m.winner,
      targetScore: m.targetScore,
      firstInnings: toInnings(m.firstInnings),
      secondInnings: toInnings(m.secondInnings),
      userId: m.userId,
      scorerUids: m.scorerUids,
    }));
  }

  static async countMatches(): Promise<number> {
    // Bug Hunt 8 S6: Home counts are account-scoped.
    return (await filterToLocalOwner(await db.matches.toArray())).length;
  }

  /**
   * Wave P (audit #22): archive fingerprint for the career stats
   * session cache. Originally an index-only scan (record count +
   * newest updatedAt) that never deserialized a scorecard.
   *
   * Bug Hunt 6 BH6-24: count + max stamp is NOT a safe cache key.
   * Restores and sync merges can replace a record's CONTENT while
   * preserving its updatedAt (and delete + same-stamp replacement
   * preserves both count and max), so the memo served stale
   * careers for the whole session. The fingerprint now folds a
   * per-record FNV-1a hash of each record's canonical JSON (in
   * updatedAt index order) into the key: any content change to
   * any record moves it. Reading + hashing the records is real
   * work, but it is still far cheaper than the aggregation the
   * cache exists to skip (identity indexing + per-player
   * grouping over every innings of every match).
   */
  static async getArchiveFingerprint(): Promise<{
    count: number;
    maxUpdatedAt: string;
    contentHash: string;
  }> {
    const records = await db.matches.orderBy('updatedAt').toArray();
    let maxUpdatedAt = '';
    let contentHash = '';
    for (const record of records) {
      const stamp = record.updatedAt || '';
      if (stamp > maxUpdatedAt) maxUpdatedAt = stamp;
      contentHash = fnv1aChecksum(
        `${contentHash}|${record.id}:${fnv1aChecksum(canonicalStringify(record))}`
      );
    }
    return { count: records.length, maxUpdatedAt, contentHash };
  }

  static async countOngoingMatches(): Promise<number> {
    return db.matches.where('status').equals('ONGOING').count();
  }

  static async countCompletedMatches(): Promise<number> {
    return db.matches.where('status').equals('COMPLETED').count();
  }

  static async getRecentMatches(limit: number = 5): Promise<MatchScorecard[]> {
    return db.matches.orderBy('updatedAt').reverse().limit(limit).toArray();
  }

  static async getOngoingMatches(): Promise<MatchScorecard[]> {
    const rows = await db.matches
      .where('status')
      .equals('ONGOING')
      .reverse()
      .sortBy('updatedAt');
    return filterToLocalOwner(rows);
  }

  static async getCompletedMatches(): Promise<MatchScorecard[]> {
    const rows = await db.matches
      .where('status')
      .equals('COMPLETED')
      .reverse()
      .sortBy('updatedAt');
    return filterToLocalOwner(rows);
  }

  static async getLatestOngoingMatch(): Promise<MatchScorecard | undefined> {
    const list = await this.getOngoingMatches();
    return list.length > 0 ? list[0] : undefined;
  }

  /**
   * Retrieves the most recently active or ongoing match state for instant application restoration.
   */
  static async getLastActiveMatch(): Promise<MatchScorecard | undefined> {
    const lastId = await StorageManagerService.getLastActiveMatchId();
    if (lastId) {
      const match = await this.getMatch(lastId);
      if (match) return match;
    }
    return this.getLatestOngoingMatch();
  }

  static async deleteMatch(id: string): Promise<void> {
    await db.transaction('rw', [db.matches, db.match_events, db.app_metadata], async () => {
      await db.matches.delete(id);
      await db.match_events.where('matchId').equals(id).delete();
      const lastId = await StorageManagerService.getLastActiveMatchId();
      if (lastId === id) {
        await db.app_metadata.delete('last_active_match_id');
      }
    });

    // P3-M4: the record itself is gone, so the app_metadata
    // failure record is the only surface for a failed queue write.
    // D3-1: queueMutationSafely never throws, so the D-H3 live
    // unpublish below ALWAYS runs — a failed chunk load used to
    // skip it (and the DELETE op), resurrecting the match on the
    // next pull.
    await queueMutationSafely('DELETE_MATCH', { id }, id);
    unpublishDeletedMatch(id);
  }

  static async deleteMatches(ids: string[]): Promise<void> {
    await db.transaction('rw', [db.matches, db.match_events, db.app_metadata], async () => {
      await db.matches.bulkDelete(ids);
      for (const id of ids) {
        await db.match_events.where('matchId').equals(id).delete();
      }
      const lastId = await StorageManagerService.getLastActiveMatchId();
      if (lastId && ids.includes(lastId)) {
        await db.app_metadata.delete('last_active_match_id');
      }
    });

    for (const id of ids) {
      // P3-M4 + D3-1: record failed queue writes (see
      // deleteMatch); the helper never throws, so one id's chunk
      // failure can no longer abort the loop and leave the
      // remaining ids unqueued and still broadcasting.
      await queueMutationSafely('DELETE_MATCH', { id }, id);
      unpublishDeletedMatch(id);
    }
  }

  static async saveEvents(events: DomainEvent[]): Promise<void> {
    await db.match_events.bulkPut(events);
  }

  static async saveEventsDelta(events: DomainEvent[], fromIndex: number): Promise<void> {
    const delta = events.slice(fromIndex);
    if (delta.length > 0) {
      await db.match_events.bulkPut(delta);
    }
  }

  static async getEventsForMatch(matchId: string): Promise<DomainEvent[]> {
    return db.match_events
      .where('matchId')
      .equals(matchId)
      .sortBy('version');
  }
}
