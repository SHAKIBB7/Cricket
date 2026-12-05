/**
 * Bug Hunt 6 — Wave 3 pins: account deletion (BH6-14,
 * BH6-46/47) and the LivePushService notify request shape
 * (BH6-04b).
 *
 * BH6-14: the deletion path used to LIST matches/{id}/sharing
 * to find the state doc. The rules' concrete list rule admits
 * only listed scorers — the owner's list is DENIED — so every
 * deletion with ≥1 cloud match failed. The fix addresses the
 * state doc directly (owner get IS admitted). The Firestore
 * mock below MODELS those rules: a list over a `sharing`
 * collection rejects permission-denied; a get on the `state`
 * doc succeeds. The deletion runs through the REAL default
 * cloud steps (only unrelated steps are stubbed), so the pin
 * covers the actual production path.
 *
 * BH6-46/47: the push-subscription step is tri-state now
 * (deleted / failed / no-live-subscription-here). A failure
 * warns; a missing subscription warns ONLY when local state
 * suggests one exists elsewhere (followed teams).
 *
 * BH6-04b: buildNotifyRequest must never construct the legacy
 * {payload} request (the server 422s it and the transition
 * retried forever). A wicket on a snapshot without a `current`
 * block is built from the innings summary instead, and a
 * snapshot that cannot form a valid kind request skips the
 * notify (transition consumed, no retry loop).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveMatchSnapshot } from '../domain/live/types';

const UID = 'uid_1';

/* ------------------------------------------------------------------ */
/* Rules-modelling Firestore mock                                      */
/* ------------------------------------------------------------------ */

type DocData = Record<string, unknown>;

const store = {
  docs: new Map<string, DocData>(),
};

const sharingListAttempts: string[] = [];

function pathOf(ref: { segments: string[] }): string {
  return ref.segments.join('/');
}

function docData(path: string): DocData | undefined {
  return store.docs.get(path);
}

function makeDocSnap(path: string) {
  const data = docData(path);
  return {
    id: path.split('/').pop(),
    ref: { segments: path.split('/') },
    exists: () => data !== undefined,
    data: () => data,
  };
}

function docsUnder(collectionPath: string): Array<ReturnType<typeof makeDocSnap>> {
  const prefix = `${collectionPath}/`;
  const out: Array<ReturnType<typeof makeDocSnap>> = [];
  for (const path of store.docs.keys()) {
    if (!path.startsWith(prefix)) continue;
    const rest = path.slice(prefix.length);
    if (rest.includes('/')) continue; // direct children only
    out.push(makeDocSnap(path));
  }
  return out;
}

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db: unknown, ...segments: string[]) => ({
    kind: 'collection',
    segments,
  })),
  doc: vi.fn((_db: unknown, ...segments: string[]) => ({
    kind: 'doc',
    segments,
  })),
  query: vi.fn((colRef: unknown, ...filters: unknown[]) => ({
    kind: 'query',
    colRef,
    filters,
  })),
  where: vi.fn((field: string, op: string, val: unknown) => ({ field, op, val })),
  getDocs: vi.fn(async (target: { kind: string; colRef?: { segments: string[] }; segments?: string[]; filters?: Array<{ field: string; val: unknown }> }) => {
    const colRef = target.kind === 'query' ? target.colRef! : target;
    const collectionPath = colRef.segments!.join('/');
    // THE RULES MODEL: listing a `sharing` subcollection is
    // admitted only for listed scorers — the owner's list is
    // denied. Any code that lists it fails, exactly like
    // production did before BH6-14.
    if (colRef.segments!.includes('sharing')) {
      sharingListAttempts.push(collectionPath);
      const err = new Error('Missing or insufficient permissions.') as Error & { code?: string };
      err.code = 'permission-denied';
      throw err;
    }
    let docs = docsUnder(collectionPath);
    for (const filter of target.filters ?? []) {
      docs = docs.filter((d) => (d.data() as DocData)[filter.field] === filter.val);
    }
    return { docs, empty: docs.length === 0, size: docs.length };
  }),
  getDoc: vi.fn(async (ref: { segments: string[] }) => makeDocSnap(pathOf(ref))),
  setDoc: vi.fn(async (ref: { segments: string[] }, data: DocData) => {
    store.docs.set(pathOf(ref), data);
  }),
  deleteDoc: vi.fn(async (ref: { segments: string[] }) => {
    store.docs.delete(pathOf(ref));
  }),
  writeBatch: vi.fn(() => {
    const deletes: Array<{ segments: string[] }> = [];
    return {
      delete: (ref: { segments: string[] }) => { deletes.push(ref); },
      commit: async () => {
        for (const ref of deletes) store.docs.delete(pathOf(ref));
      },
    };
  }),
}));

vi.mock('../infrastructure/auth/firebase', () => ({
  firestore: {},
  auth: {
    currentUser: {
      // Literal, not the UID const: vi.mock factories are
      // hoisted above the const declarations.
      uid: 'uid_1',
      getIdToken: async () => 'id-token',
    },
  },
  checkFirebaseConfigured: () => true,
}));

import { AccountDeletionService, type AccountDeletionDeps } from '../infrastructure/auth/AccountDeletionService';
import {
  deleteOwnPushSubscription,
  notifyPublishedSnapshot,
  resetLivePushNotifyState,
} from '../infrastructure/live/LivePushService';

/* ------------------------------------------------------------------ */
/* BH6-14 — deletion completes for a user WITH cloud matches           */
/* ------------------------------------------------------------------ */

describe('BH6-14 — account deletion never lists the sharing subcollection', () => {
  beforeEach(() => {
    store.docs.clear();
    sharingListAttempts.length = 0;
    // One owned cloud match WITH a sharing state doc and event
    // chunks, one live match with a viewer, and the profile doc.
    store.docs.set('matches/m-del', { id: 'm-del', userId: UID });
    store.docs.set('matches/m-del/sharing/state', { scorerUids: ['scorer_1'] });
    store.docs.set('matches/m-del/eventChunks/c0', { fromVersion: 1, toVersion: 2 });
    store.docs.set('live_matches/lm-del', { id: 'lm-del', ownerUid: UID });
    store.docs.set('live_matches/lm-del/viewers/v1', { heartbeat: 1 });
    store.docs.set('users/uid_1', { uid: UID });
  });

  it('deletes matches, sharing state, chunks, live match and profile via the REAL default steps', async () => {
    const result = await AccountDeletionService.deleteAccount({
      currentUid: () => UID,
      // Everything except the two cloud-deletion steps under
      // test is stubbed: the REAL defaultDeleteOwnedCollection
      // and defaultDeleteOwnedLiveMatches run against the
      // rules-modelling mock.
      deleteSupabaseMirror: async () => {},
      deletePushSubscription: async () => 'deleted' as const,
      deleteUserDoc: async () => { store.docs.delete(`users/${UID}`); },
      wipeLocal: async () => {},
      deleteAuthUser: async () => {},
      signOut: async () => {},
    });

    expect(result).toEqual({ status: 'deleted' });
    // The sharing subcollection was never listed…
    expect(sharingListAttempts).toEqual([]);
    // …and everything is actually gone, including the sharing
    // state doc (addressed directly) and the event chunks.
    expect(store.docs.has('matches/m-del')).toBe(false);
    expect(store.docs.has('matches/m-del/sharing/state')).toBe(false);
    expect(store.docs.has('matches/m-del/eventChunks/c0')).toBe(false);
    expect(store.docs.has('live_matches/lm-del')).toBe(false);
    expect(store.docs.has('live_matches/lm-del/viewers/v1')).toBe(false);
    expect(store.docs.has('users/uid_1')).toBe(false);
    expect(store.docs.size).toBe(0);
  });

  it('a match WITHOUT a sharing state doc deletes cleanly too (get misses, nothing enqueued)', async () => {
    store.docs.delete('matches/m-del/sharing/state');
    const result = await AccountDeletionService.deleteAccount({
      currentUid: () => UID,
      deleteSupabaseMirror: async () => {},
      deletePushSubscription: async () => 'deleted' as const,
      deleteUserDoc: async () => {},
      wipeLocal: async () => {},
      deleteAuthUser: async () => {},
      signOut: async () => {},
    });
    expect(result).toEqual({ status: 'deleted' });
    expect(sharingListAttempts).toEqual([]);
    expect(store.docs.has('matches/m-del')).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* BH6-46/47 — push-subscription tri-state in the deletion result      */
/* ------------------------------------------------------------------ */

function deletionDeps(overrides: Partial<AccountDeletionDeps>): Partial<AccountDeletionDeps> {
  return {
    currentUid: () => UID,
    deleteOwnedCollection: async () => 0,
    deleteOwnedLiveMatches: async () => 0,
    deleteSupabaseMirror: async () => {},
    deletePushSubscription: async () => 'deleted' as const,
    deleteUserDoc: async () => {},
    wipeLocal: async () => {},
    deleteAuthUser: async () => {},
    signOut: async () => {},
    ...overrides,
  };
}

describe('BH6-46/47 — push-subscription outcome surfaces as a warning', () => {
  it("a FAILED unsubscribe warns 'pushSubscription' but the deletion still completes", async () => {
    const result = await AccountDeletionService.deleteAccount(deletionDeps({
      deletePushSubscription: async () => 'failed' as const,
    }));
    expect(result).toEqual({ status: 'deleted', warnings: ['pushSubscription'] });
  });

  it('a THROWING unsubscribe seam is a failure too (warns, never aborts)', async () => {
    const result = await AccountDeletionService.deleteAccount(deletionDeps({
      deletePushSubscription: async () => { throw new Error('network down'); },
    }));
    expect(result).toEqual({ status: 'deleted', warnings: ['pushSubscription'] });
  });

  it('no live subscription HERE + locally followed teams ⇒ warn (it likely lives on another device)', async () => {
    const result = await AccountDeletionService.deleteAccount(deletionDeps({
      deletePushSubscription: async () => 'no-live-subscription-here' as const,
      hasLocalPushTraces: async () => true,
    }));
    expect(result).toEqual({ status: 'deleted', warnings: ['pushSubscription'] });
  });

  it('no live subscription here + NO local traces ⇒ silent (the user plainly never subscribed)', async () => {
    const result = await AccountDeletionService.deleteAccount(deletionDeps({
      deletePushSubscription: async () => 'no-live-subscription-here' as const,
      hasLocalPushTraces: async () => false,
    }));
    expect(result).toEqual({ status: 'deleted' });
  });

  it('a deleted subscription never warns, even with local traces', async () => {
    const result = await AccountDeletionService.deleteAccount(deletionDeps({
      deletePushSubscription: async () => 'deleted' as const,
      hasLocalPushTraces: async () => true,
    }));
    expect(result).toEqual({ status: 'deleted' });
  });

  it('deleteOwnPushSubscription itself reports the tri-state (no browser subscription ⇒ no-live-subscription-here)', async () => {
    // Node test env has no service-worker registration, so
    // there is provably no live subscription in THIS browser.
    // The pre-BH6 contract returned `true` here — indistinguishable
    // from a real deletion.
    const outcome = await deleteOwnPushSubscription();
    expect(outcome).toBe('no-live-subscription-here');
  });
});

/* ------------------------------------------------------------------ */
/* BH6-04b — notify requests are always kind-based                     */
/* ------------------------------------------------------------------ */

/* Fixture shapes mirror src/__tests__/live-push.test.ts (the
 * real LiveMatchSnapshot / LiveInningsSummary shapes). */

function innings(wickets: number, runs = 50, player = 'SAKIB') {
  return {
    inningsNumber: 1,
    team: 'SULTANPUR',
    bowlingTeam: 'HUNGRY XI',
    runs,
    wickets,
    oversText: '3.0',
    ballsBowled: 18,
    batting: [
      {
        name: player,
        runs: 9,
        balls: 7,
        fours: 1,
        sixes: 0,
        out: true,
        dismissalText: 'c SHAKIB b HIMO',
        sr: 128.57,
      },
    ],
    bowling: [],
    extras: { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0, penalties: 0 },
    fallOfWickets:
      wickets > 0 ? [{ score: 62, wicket: wickets, overText: '3.4', player }] : [],
    partnerships: [],
    yetToBat: [],
    feed: [],
    overs: [],
    winPctByOver: null,
    batterOvers: null,
    keyMoments: null,
  };
}

function snapshot(overrides: Partial<LiveMatchSnapshot> = {}): LiveMatchSnapshot {
  return {
    schemaVersion: 2,
    matchId: 'lm-notify-w3',
    status: 'live',
    teamA: 'SULTANPUR',
    teamB: 'HUNGRY XI',
    tournamentName: 'NARSINGDI TOPY',
    venue: 'SULTANPUR HIGH SCHOOL Ground',
    squads: null,
    pointsTable: null,
    formatLabel: '6 overs',
    tossText: null,
    innings: [innings(1)],
    current: {
      battingTeam: 'SULTANPUR',
      bowlingTeam: 'HUNGRY XI',
      runs: 62,
      wickets: 1,
      oversText: '3.4',
      ballsBowled: 22,
      target: null,
      crr: 16.9,
      reqRate: null,
      runsNeeded: null,
      ballsLeft: null,
      striker: null,
      nonStriker: null,
      bowler: null,
      recentBalls: [],
      feed: [],
      overs: [],
      winPct: null,
    },
    statusLine: 'SULTANPUR 62/1 (3.4 ov)',
    resultText: null,
    startedAt: '2026-12-01T13:00:00.000Z',
    ...overrides,
  } as LiveMatchSnapshot;
}

describe('BH6-04b — a wicket without a `current` block never builds a {payload} request', () => {
  beforeEach(() => {
    resetLivePushNotifyState();
    vi.unstubAllGlobals();
  });

  function stubFetchOk() {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  function postedBodies(fetchMock: ReturnType<typeof stubFetchOk>): Array<Record<string, unknown>> {
    return fetchMock.mock.calls.map((call) => {
      const init = (call as unknown as [string, { body: string }])[1];
      return JSON.parse(init.body) as Record<string, unknown>;
    });
  }

  it('builds a proper kind=wicket request from the innings summary', async () => {
    const fetchMock = stubFetchOk();
    // Start event (2 posts: match_start + innings_start).
    await notifyPublishedSnapshot('lm-notify-w3', snapshot());
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // The wicket ball lands on a snapshot whose `current`
    // block is missing (older publisher / partial snapshot).
    // Pre-BH6-04b this built {payload:{title,body}} — the
    // server 422s that shape and the transition retried
    // forever.
    await notifyPublishedSnapshot('lm-notify-w3', snapshot({
      current: null,
      innings: [innings(2, 62)],
    }));

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const bodies = postedBodies(fetchMock);
    for (const body of bodies) {
      expect(body).not.toHaveProperty('payload');
      expect(typeof body.kind).toBe('string');
    }
    const wicket = bodies[2];
    expect(wicket.kind).toBe('wicket');
    const params = wicket.params as Record<string, unknown>;
    expect(params.battingTeam).toBe('SULTANPUR');
    expect(params.runs).toBe(62);
    expect(params.wickets).toBe(2);
    expect(String(params.dismissal)).toContain('SAKIB');
  });

  it('a snapshot that cannot form a valid request is skipped — and the transition is consumed, not retried', async () => {
    const fetchMock = stubFetchOk();
    await notifyPublishedSnapshot('lm-notify-w3', snapshot());
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Wicket falls, but the innings summary is malformed (no
    // batting team): no valid kind request can be formed.
    await notifyPublishedSnapshot('lm-notify-w3', snapshot({
      current: null,
      innings: [{ ...innings(2, 62), team: undefined as never }],
    }));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // A later snapshot with the SAME wicket count must NOT
    // fire either: the skipped transition was consumed
    // (previousNotified advanced past it). Had the state
    // rolled back, the diff (1 → 2 wickets) would fire a
    // wicket notify here.
    await notifyPublishedSnapshot('lm-notify-w3', snapshot({
      current: null,
      innings: [innings(2, 62)],
    }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
