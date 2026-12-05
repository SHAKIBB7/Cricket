import { auth, checkFirebaseConfigured } from './firebase';
import type { DeleteOwnPushSubscriptionResult } from '../live/LivePushService';

/**
 * Account deletion (Wave Y1, audit #25).
 *
 * Before this service the app offered no account deletion at
 * all: the Profile danger zone wiped only the LOCAL database,
 * users/{uid} could never be deleted (the rules denied delete
 * to everyone), and the Firebase Auth account itself was
 * untouchable from inside the product — erasure was not
 * achievable by the user. The rules now allow owner delete on
 * users/{uid}; this service is the flow that uses it.
 *
 * Orchestration order (fixed, and pinned by tests):
 *  1. The existing local wipe (LocalDatabaseWipe — the same
 *     implementation the Profile Clear Database button runs:
 *     live unpublish, one transaction, D-4 tombstone).
 *  2. Cloud deletes for the signed-in uid, best-effort PER
 *     COLLECTION with a failure summary: owned matches (with
 *     their sharing/state subdocuments), owned live_matches
 *     docs (with their viewers subcollection), teams,
 *     tournaments, grounds. If ANY of these fail, the flow
 *     STOPS — steps 3–5 do not run — and reports exactly which
 *     collections failed, so the user can retry against a
 *     half-deleted account instead of an orphaned one whose
 *     Auth user (and therefore delete permission) is gone.
 *  3. users/{uid} itself (same stop-on-failure gate).
 *  4. This device's push subscription document (best-effort:
 *     an orphaned notification doc must not block erasure).
 *  5. Firebase Auth currentUser.delete(). A
 *     `auth/requires-recent-login` rejection is surfaced as a
 *     distinct result so the UI can ask the user to sign in
 *     again and retry — no re-auth flow is built here.
 *  6. Sign out (best-effort; after a successful Auth delete the
 *     session is already dead, so failures are ignored). The
 *     redirect home is the UI's job.
 *
 * Wave Y2 addendum: between steps 3 and 4 the flow also
 * attempts to delete the uid's rows from the SUPABASE mirror
 * tables (matches/teams/tournaments/grounds by user_id) —
 * Y1 left those rows orphaned. The mirror attempt is a
 * WARNING, never a gate: Firestore is the store of record and
 * the mirror's applied schema is unverified (audit B), so
 * blocking erasure on an unreachable mirror would be worse
 * than leaving mirror rows behind. A failure is reported in
 * the result's `warnings` (['supabaseMirror']) and deletion
 * proceeds; a FIRESTORE failure keeps the step-2/3
 * stop-before-Auth semantics exactly as before.
 *
 * Every step goes through an injectable seam (Deps) so the
 * orchestration is unit-testable with the same module-mock
 * style the neighbouring suites use; production callers pass
 * nothing and get the real implementations.
 */

export type AccountDeletionResult =
  | {
      status: 'deleted';
      /** Non-fatal erasure warnings (Wave Y2): machine names
       * of best-effort cleanups that failed while the account
       * itself WAS deleted. 'supabaseMirror' — the Supabase
       * mirror rows for the uid could not be deleted (mirror
       * unreachable / schema unverified). 'pushSubscription'
       * (Bug Hunt 6 BH6-46/BH6-47) — this device's push
       * subscription document could not be deleted, or none
       * could be deleted from here while local state says one
       * likely exists on another device; it is orphaned now
       * that the Auth user is gone. */
      warnings?: string[];
    }
  | { status: 'not-signed-in' }
  | {
      status: 'cloud-delete-failed';
      /** Machine names of the units that failed: 'matches',
       * 'liveMatches', 'teams', 'tournaments', 'grounds',
       * 'profile'. The Auth user was NOT deleted. */
      failedCollections: string[];
    }
  | { status: 'requires-recent-login' }
  | { status: 'error'; message: string };

export interface AccountDeletionDeps {
  wipeLocal: () => Promise<void>;
  /** Deletes every owned doc in one collection; matches also
   * deletes each match's sharing subdocuments. Resolves with
   * the number of parent documents deleted. */
  deleteOwnedCollection: (
    collection: 'matches' | 'teams' | 'tournaments' | 'grounds',
    uid: string,
  ) => Promise<number>;
  deleteOwnedLiveMatches: (uid: string) => Promise<number>;
  deleteUserDoc: (uid: string) => Promise<void>;
  /** Wave Y2: deletes the uid's rows from the Supabase mirror
   * tables. Optional seam — when a caller doesn't provide it,
   * the production default runs. Failures are warnings, never
   * gates (see the file header). */
  deleteSupabaseMirror?: (uid: string) => Promise<void>;
  /** Bug Hunt 6 BH6-46/BH6-47: tri-state since the fix wave —
   * 'deleted' | 'failed' | 'no-live-subscription-here' (see
   * LivePushService). A 'failed' outcome, and a
   * 'no-live-subscription-here' outcome with local push
   * traces, both surface as the 'pushSubscription' warning. */
  deletePushSubscription: () => Promise<DeleteOwnPushSubscriptionResult>;
  /** Bug Hunt 6 BH6-47: whether local state indicates a push
   * subscription likely exists on ANOTHER device (locally
   * followed teams are the trace — following is what creates
   * subscriptions). Optional seam; the production default
   * reads LivePushService's followed-teams list. Consulted
   * only when deletePushSubscription reports
   * 'no-live-subscription-here'. */
  hasLocalPushTraces?: () => Promise<boolean>;
  deleteAuthUser: () => Promise<void>;
  signOut: () => Promise<void>;
  currentUid: () => string | null;
}

/** Firestore writeBatch limit; deletes are chunked to it. */
const FIRESTORE_BATCH_LIMIT = 500;

async function flushBatch(
  batchFactory: () => { delete: (ref: unknown) => void; commit: () => Promise<void> },
  refs: unknown[],
): Promise<void> {
  for (let i = 0; i < refs.length; i += FIRESTORE_BATCH_LIMIT) {
    const batch = batchFactory();
    for (const ref of refs.slice(i, i + FIRESTORE_BATCH_LIMIT)) {
      batch.delete(ref);
    }
    await batch.commit();
  }
}

async function defaultDeleteOwnedCollection(
  collection: 'matches' | 'teams' | 'tournaments' | 'grounds',
  uid: string,
): Promise<number> {
  const { collection: fsCollection, query: fsQuery, where: fsWhere, getDocs, writeBatch } =
    await import('firebase/firestore');
  const { firestore } = await import('./firebase');
  const snap = await getDocs(
    fsQuery(fsCollection(firestore, collection), fsWhere('userId', '==', uid)),
  );
  const refs: unknown[] = [];
  for (const docSnap of snap.docs) {
    if (collection === 'matches') {
      // The sharing/state subdocument (Wave R2) does not die
      // with its parent — delete it explicitly.
      // Bug Hunt 6 BH6-14: address the state document
      // DIRECTLY. The old code LISTED the sharing
      // subcollection as the owner, but the rules' concrete
      // list rule for matches/{id}/sharing admits only listed
      // scorers — the owner never is one — so the query was
      // denied, getDocs threw, and account deletion failed for
      // EVERY user with at least one cloud match. The state
      // document's id is a known constant ('state') and the
      // owner's GET on it IS admitted, so a targeted getDoc is
      // both sufficient and permitted. No list query over the
      // sharing subcollection may be reintroduced here.
      const { doc: fsDoc, getDoc } = await import('firebase/firestore');
      const sharingStateSnap = await getDoc(
        fsDoc(firestore, 'matches', docSnap.id, 'sharing', 'state'),
      );
      if (sharingStateSnap.exists()) refs.push(sharingStateSnap.ref);
      // Same for the eventChunks subcollection (Wave Y2): the
      // match's replicated event log must not outlive the
      // account that owned it.
      const chunksSnap = await getDocs(
        fsCollection(firestore, 'matches', docSnap.id, 'eventChunks'),
      );
      for (const chunkDoc of chunksSnap.docs) refs.push(chunkDoc.ref);
    }
    refs.push(docSnap.ref);
  }
  await flushBatch(
    () => writeBatch(firestore) as { delete: (ref: unknown) => void; commit: () => Promise<void> },
    refs,
  );
  return snap.docs.length;
}

async function defaultDeleteOwnedLiveMatches(uid: string): Promise<number> {
  const { collection: fsCollection, query: fsQuery, where: fsWhere, getDocs, writeBatch } =
    await import('firebase/firestore');
  const { firestore } = await import('./firebase');
  const snap = await getDocs(
    fsQuery(fsCollection(firestore, 'live_matches'), fsWhere('ownerUid', '==', uid)),
  );
  const refs: unknown[] = [];
  for (const docSnap of snap.docs) {
    // Presence docs under viewers/ are ephemeral, but erasure
    // should not leave them behind either.
    const viewersSnap = await getDocs(
      fsCollection(firestore, 'live_matches', docSnap.id, 'viewers'),
    );
    for (const viewerDoc of viewersSnap.docs) refs.push(viewerDoc.ref);
    refs.push(docSnap.ref);
  }
  await flushBatch(
    () => writeBatch(firestore) as { delete: (ref: unknown) => void; commit: () => Promise<void> },
    refs,
  );
  return snap.docs.length;
}

/**
 * Wave Y2: deletes the uid's rows from the Supabase mirror
 * tables (matches/teams/tournaments/grounds carry user_id).
 * Uses the same client seam SyncEngine uses — a client
 * authenticated with the current session's token, so the
 * mirror's RLS owner policies admit the deletes. No-ops when
 * Supabase is not configured. Throws on any table error; the
 * caller converts that into a warning, never a gate.
 */
async function defaultDeleteSupabaseMirror(uid: string): Promise<void> {
  const { getSupabaseClient, checkSupabaseConfigured } = await import('./supabase');
  if (!checkSupabaseConfigured()) return;
  const { SyncEngine } = await import('../sync/SyncEngine');
  const session = await SyncEngine.getAuthenticatedSession();
  const client = getSupabaseClient(session?.token ?? null);
  for (const table of ['matches', 'teams', 'tournaments', 'grounds'] as const) {
    const { error } = await client.from(table).delete().eq('user_id', uid);
    if (error) throw error;
  }
}

async function defaultDeleteUserDoc(uid: string): Promise<void> {
  const { doc, deleteDoc } = await import('firebase/firestore');
  const { firestore } = await import('./firebase');
  await deleteDoc(doc(firestore, 'users', uid));
}

async function defaultHasLocalPushTraces(): Promise<boolean> {
  try {
    const { readFollowedTeams } = await import('../live/LivePushService');
    return readFollowedTeams().length > 0;
  } catch {
    return false;
  }
}

function defaultDeps(): AccountDeletionDeps {
  return {
    wipeLocal: async () => {
      const { wipeLocalDatabase } = await import('../storage/LocalDatabaseWipe');
      await wipeLocalDatabase();
    },
    deleteOwnedCollection: defaultDeleteOwnedCollection,
    deleteOwnedLiveMatches: defaultDeleteOwnedLiveMatches,
    deleteUserDoc: defaultDeleteUserDoc,
    deleteSupabaseMirror: defaultDeleteSupabaseMirror,
    deletePushSubscription: async () => {
      const { deleteOwnPushSubscription } = await import('../live/LivePushService');
      return deleteOwnPushSubscription();
    },
    hasLocalPushTraces: defaultHasLocalPushTraces,
    deleteAuthUser: async () => {
      const user = auth?.currentUser;
      if (!user) throw new Error('No signed-in user to delete.');
      await user.delete();
    },
    signOut: async () => {
      const { FirebaseAuthService } = await import('./FirebaseAuthService');
      await FirebaseAuthService.signOutUser();
    },
    currentUid: () => {
      try {
        return auth?.currentUser?.uid ?? null;
      } catch {
        return null;
      }
    },
  };
}

export class AccountDeletionService {
  /**
   * Runs the full deletion orchestration for the signed-in
   * user. Never throws — every outcome is a result value the
   * UI renders. See the file header for the order and the
   * stop-on-failure semantics.
   */
  static async deleteAccount(
    overrides: Partial<AccountDeletionDeps> = {},
  ): Promise<AccountDeletionResult> {
    const deps: AccountDeletionDeps = { ...defaultDeps(), ...overrides };
    const uid = deps.currentUid();
    if (!uid) {
      return { status: 'not-signed-in' };
    }

    // 1. Local wipe (the existing Profile danger-zone wipe).
    try {
      await deps.wipeLocal();
    } catch (err) {
      return {
        status: 'error',
        message: err instanceof Error ? err.message : 'Local wipe failed.',
      };
    }

    // 2. Cloud deletes, best-effort per collection. When
    // Firebase is not configured there is no cloud to delete
    // from (the Auth user cannot exist either in practice) —
    // the steps resolve as no-ops through their seams.
    const failedCollections: string[] = [];
    const attempt = async (name: string, run: () => Promise<unknown>): Promise<void> => {
      try {
        await run();
      } catch (err) {
        console.warn(`AccountDeletionService: cloud delete failed for ${name}`, err);
        failedCollections.push(name);
      }
    };

    if (checkFirebaseConfigured()) {
      await attempt('matches', () => deps.deleteOwnedCollection('matches', uid));
      await attempt('liveMatches', () => deps.deleteOwnedLiveMatches(uid));
      await attempt('teams', () => deps.deleteOwnedCollection('teams', uid));
      await attempt('tournaments', () => deps.deleteOwnedCollection('tournaments', uid));
      await attempt('grounds', () => deps.deleteOwnedCollection('grounds', uid));
      // 3. The profile document itself, under the same gate.
      await attempt('profile', () => deps.deleteUserDoc(uid));
    }

    if (failedCollections.length > 0) {
      // STOP before the push step and the Auth deletion: with
      // the Auth user gone, the rules would deny the retries
      // these collections still need.
      return { status: 'cloud-delete-failed', failedCollections };
    }

    // 3b. Wave Y2: the Supabase mirror rows. Attempted only
    // once the Firestore erasure has fully landed; a failure
    // is recorded as a warning and deletion PROCEEDS —
    // Firestore is the store of record, and the mirror's
    // applied schema is unverified, so an unreachable mirror
    // must never hold the account hostage.
    const warnings: string[] = [];
    try {
      await (deps.deleteSupabaseMirror ?? defaultDeleteSupabaseMirror)(uid);
    } catch (err) {
      console.warn('AccountDeletionService: Supabase mirror delete failed', err);
      warnings.push('supabaseMirror');
    }

    // 4. This device's push subscription (best-effort).
    // Bug Hunt 6 BH6-46/BH6-47: the outcome is no longer
    // discarded. A FAILED delete means the subscription
    // document survives as an orphan (its endpoint stays
    // addressable by the fan-out until it 410s) — warn. A
    // NO-LIVE-SUBSCRIPTION-HERE outcome means this browser
    // could not delete anything; when local traces (followed
    // teams) say the user does subscribe from somewhere, a
    // document likely survives on another device — warn too.
    // A user who plainly never subscribed stays silent.
    let pushOutcome: DeleteOwnPushSubscriptionResult;
    try {
      pushOutcome = await deps.deletePushSubscription();
    } catch {
      // deleteOwnPushSubscription never throws by contract; a
      // misbehaving seam must not block erasure either — but
      // it IS a failed delete, so it warns like one.
      pushOutcome = 'failed';
    }
    if (pushOutcome === 'failed') {
      warnings.push('pushSubscription');
    } else if (pushOutcome === 'no-live-subscription-here') {
      let traces = false;
      try {
        traces = await (deps.hasLocalPushTraces ?? defaultHasLocalPushTraces)();
      } catch {
        traces = false;
      }
      if (traces) warnings.push('pushSubscription');
    }

    // 5. The Auth user itself.
    try {
      await deps.deleteAuthUser();
    } catch (err) {
      const code = (err as { code?: unknown })?.code;
      if (code === 'auth/requires-recent-login') {
        return { status: 'requires-recent-login' };
      }
      return {
        status: 'error',
        message: err instanceof Error ? err.message : 'Account deletion failed.',
      };
    }

    // 6. Sign out (the session is already invalidated by the
    // delete; this clears the app's own auth state).
    try {
      await deps.signOut();
    } catch {
      // Best effort — the account is gone either way.
    }
    return warnings.length > 0
      ? { status: 'deleted', warnings }
      : { status: 'deleted' };
  }
}
