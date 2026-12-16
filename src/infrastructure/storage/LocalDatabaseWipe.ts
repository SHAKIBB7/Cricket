import { db } from '../database/dexie-db';

/**
 * The local database wipe (Wave Y1, audit #25): extracted from
 * the Profile page's Clear Database handler so the account
 * deletion flow (AccountDeletionService) runs the EXACT same
 * wipe as its first step instead of a second implementation
 * drifting beside it. Behaviour is unchanged from the page
 * version (bug hunts 2026-11-26 D-H3/D-M6 and bug hunt 3 D3-10):
 *
 *  1. Every public live broadcast is ended first (the live docs
 *     would otherwise outlive the data), and the per-device
 *     broadcast flags are cleared.
 *  2. The table clears run in ONE Dexie transaction
 *     (all-or-nothing) with the sync outbox cleared FIRST inside
 *     it — a mid-wipe failure changes nothing and arms nothing.
 *  3. The D-4 tombstone (`csp_db_cleared_at`) is stamped only
 *     AFTER the wipe commits: SyncEngine's pull reads it and
 *     refuses to resurrect cloud records that predate the clear,
 *     queueing tombstone DELETEs for them instead. The marker
 *     lives in localStorage (which this wipe does not touch)
 *     because it must survive the database it describes.
 *
 * Throws on failure — callers decide how to surface it.
 */
export async function wipeLocalDatabase(): Promise<void> {
  // Production Readiness 2026-12-16 (B1): resolve WHO is clearing
  // before the profile is wiped — the tombstone is stamped with
  // this uid and only that account's pull honours it.
  let clearingUid: string | null = null;
  try {
    const scope = await import('@/infrastructure/auth/localOwnerScope');
    clearingUid = await scope.resolveLocalOwnerUid();
  } catch {
    clearingUid = null;
  }
  // Bug hunt 2026-11-26 D-H3/D-M6: the wipe also ends every
  // public live broadcast (the docs would otherwise outlive
  // the data), clears the broadcast flags, and wipes grounds,
  // the local user profile and the last-active-match pointer
  // — a "cleared" database that kept the profile, the grounds
  // and a pointer to a deleted match was not cleared.
  try {
    const liveIds = await db.matches.toCollection().primaryKeys();
    const live = await import('@/infrastructure/live/LivePublishService');
    const flags = await import('@/infrastructure/live/liveBroadcastFlag');
    for (const mid of liveIds) {
      await live.unpublishLiveMatch(String(mid));
    }
    flags.clearAllLiveBroadcastFlags();
    // Production Readiness 2026-12-16 (C): public tournament
    // docs outlive the wipe exactly like live match docs did —
    // unpublish every local tournament too. The pending-delete
    // queue (localStorage) survives the wipe and drains on the
    // next publish/unpublish/online event.
    const tournamentIds = await db.tournaments.toCollection().primaryKeys();
    const tourney = await import(
      '@/infrastructure/live/TournamentPublishService'
    );
    for (const tid of tournamentIds) {
      await tourney.unpublishTournament(String(tid));
    }
  } catch {
    // Live modules unavailable: the docs age out via staleness.
  }
  // Bug hunt 3 D3-10: the wipe used to be a sequence of
  // independent clears with sync_queue cleared LAST and the
  // D-4 tombstone stamped FIRST — a mid-wipe failure left a
  // half-cleared database whose surviving queued ops could
  // still upload records the user believed wiped, under a
  // tombstone that made pulls delete cloud copies of records
  // still present locally. The clears now run in ONE Dexie
  // transaction (all-or-nothing) with the outbox cleared
  // FIRST inside it, and the tombstone is stamped only AFTER
  // the wipe commits — a failed wipe changes nothing and
  // arms nothing.
  await db.transaction(
    'rw',
    [db.matches, db.match_events, db.teams, db.tournaments, db.grounds, db.user_profile, db.sync_queue, db.app_metadata, db.sync_meta],
    async () => {
      await db.sync_queue.clear();
      await db.matches.clear();
      await db.match_events.clear();
      // Wave Y2: chunk checksums are per-match sync state; if
      // they survived a wipe, a restored match could skip
      // uploading chunks the cloud no longer has.
      await db.sync_meta.clear();
      await db.teams.clear();
      await db.tournaments.clear();
      await db.grounds.clear();
      await db.user_profile.clear();
      await db.app_metadata.delete('last_active_match_id');
    },
  );
  // D-4: stamp the clear AFTER the wipe commits. The marker
  // lives in localStorage (which this wipe does not touch)
  // because it must survive the database it describes:
  // SyncEngine's pull reads 'csp_db_cleared_at' and refuses
  // to resurrect cloud records that predate the clear,
  // queueing tombstone DELETEs for them instead — without
  // it, the next sync silently restored everything the user
  // just deleted.
  try {
    // B1: uid-scoped JSON tombstone (see SyncEngine reader). A
    // guest clear stamps uid null, which no signed-in pull
    // honours — clearing as guest must not delete an account's
    // cloud records.
    localStorage.setItem('csp_db_cleared_at', JSON.stringify({ at: Date.now(), uid: clearingUid }));
  } catch {
    // Best effort — the wipe itself has already landed.
  }
}
