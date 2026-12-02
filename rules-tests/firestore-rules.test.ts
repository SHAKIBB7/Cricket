/**
 * Firestore security-rules tests (owner-scope contract).
 *
 * Runs against the Firestore emulator with the REAL rules from
 * ../firestore.rules — see README.md in this folder for how to run.
 * These tests are intentionally NOT part of the app's vitest run
 * (they need the emulator + Java); CI or a dev machine runs them.
 *
 * Contract under test (from firestore.rules):
 *  - users/{uid}: only the owner can read/write; profile shape is
 *    validated; delete is always denied.
 *  - matches/{id}: public matches are world-readable, private ones
 *    are owner-only; writes are owner-only and shape-validated.
 *  - teams / tournaments / grounds: owner-only, shape-validated.
 *  - live_matches/{id}: world-readable; create/update/delete are
 *    owner-only with shape validation, and update additionally
 *    requires the EXISTING owner (D-H1 hijack regression).
 *  - push_subscriptions/{id}: topics ONLY (split model, Bug Hunt 4
 *    D-MED-1); anonymous create/update with a locked shape; get is
 *    open (unguessable hash id); list AND delete are signed-in
 *    only (list is the scorer's fan-out query).
 *  - push_endpoints/{id}: the endpoint + keys half of a push
 *    subscription; anonymous create/update with a locked shape;
 *    get is open (unguessable hash id); list is denied for
 *    everyone; delete is open (naming the doc requires the id).
 *  - everything else: default deny.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  deleteDoc,
  serverTimestamp,
} from 'firebase/firestore';
import { describe, it, beforeAll, afterAll, beforeEach } from 'vitest';

let testEnv: RulesTestEnvironment;

const OWNER = 'user-owner';
const OTHER = 'user-other';

function validProfile() {
  return {
    displayName: 'Test Owner',
    email: 'owner@example.com',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function validMatch(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    userId: OWNER,
    teamA: 'Lions',
    teamB: 'Tigers',
    totalOvers: 20,
    status: 'ONGOING',
    currentInnings: 1,
    isPublic: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

function validTeam(id: string) {
  return {
    id,
    userId: OWNER,
    name: 'Lions XI',
    players: [],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function validTournament(id: string) {
  return {
    id,
    userId: OWNER,
    name: 'Weekend Cup',
    format: 'league',
    teams: ['Lions', 'Tigers'],
    fixtures: [],
    leagueMeetings: 1,
    matchOvers: 20,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: 'demo-cric-scorer-pro',
    firestore: {
      rules: readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8'),
      host: '127.0.0.1',
      port: 8080,
    },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

afterAll(async () => {
  await testEnv.cleanup();
});

describe('users/{uid}', () => {
  it('owner can create and read their own valid profile', async () => {
    const db = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(setDoc(doc(db, 'users', OWNER), validProfile()));
    await assertSucceeds(getDoc(doc(db, 'users', OWNER)));
  });

  it('cannot create a profile for someone else', async () => {
    const db = testEnv.authenticatedContext(OTHER).firestore();
    await assertFails(setDoc(doc(db, 'users', OWNER), validProfile()));
  });

  it('rejects an invalid profile shape (displayName too short)', async () => {
    const db = testEnv.authenticatedContext(OWNER).firestore();
    await assertFails(
      setDoc(doc(db, 'users', OWNER), { ...validProfile(), displayName: 'A' })
    );
  });

  it("cannot read another user's profile; unauthenticated reads denied", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'users', OWNER), {
        displayName: 'Test Owner',
        email: 'owner@example.com',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    });
    const otherDb = testEnv.authenticatedContext(OTHER).firestore();
    await assertFails(getDoc(doc(otherDb, 'users', OWNER)));
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anonDb, 'users', OWNER)));
  });

  it('delete is always denied, even for the owner', async () => {
    const db = testEnv.authenticatedContext(OWNER).firestore();
    await assertFails(deleteDoc(doc(db, 'users', OWNER)));
  });
});

describe('matches/{id}', () => {
  it('owner can create a valid match; invalid shapes are rejected', async () => {
    const db = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(setDoc(doc(db, 'matches', 'm1'), validMatch('m1')));
    await assertFails(
      setDoc(doc(db, 'matches', 'm2'), validMatch('m2', { totalOvers: 200 }))
    );
    await assertFails(
      setDoc(doc(db, 'matches', 'm3'), validMatch('m3', { status: 'PAUSED' }))
    );
    // Document id must match the payload id.
    await assertFails(setDoc(doc(db, 'matches', 'mX'), validMatch('mY')));
  });

  it("cannot create a match under another user's id", async () => {
    const db = testEnv.authenticatedContext(OTHER).firestore();
    await assertFails(setDoc(doc(db, 'matches', 'm1'), validMatch('m1')));
  });

  it('public matches are readable by anyone; private ones are owner-only', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      const base = {
        userId: OWNER,
        teamA: 'Lions',
        teamB: 'Tigers',
        totalOvers: 20,
        status: 'COMPLETED',
        currentInnings: 2,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      await setDoc(doc(db, 'matches', 'pub'), { ...base, id: 'pub', isPublic: true });
      await setDoc(doc(db, 'matches', 'priv'), { ...base, id: 'priv', isPublic: false });
    });
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(getDoc(doc(anonDb, 'matches', 'pub')));
    await assertFails(getDoc(doc(anonDb, 'matches', 'priv')));
    const otherDb = testEnv.authenticatedContext(OTHER).firestore();
    await assertFails(getDoc(doc(otherDb, 'matches', 'priv')));
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(getDoc(doc(ownerDb, 'matches', 'priv')));
  });
});

describe('teams / tournaments (owner-only)', () => {
  it('owner can write valid docs; others cannot read or write', async () => {
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(setDoc(doc(ownerDb, 'teams', 't1'), validTeam('t1')));
    await assertSucceeds(
      setDoc(doc(ownerDb, 'tournaments', 'cup1'), validTournament('cup1'))
    );

    const otherDb = testEnv.authenticatedContext(OTHER).firestore();
    await assertFails(getDoc(doc(otherDb, 'teams', 't1')));
    await assertFails(setDoc(doc(otherDb, 'teams', 't2'), validTeam('t2')));
    await assertFails(getDoc(doc(otherDb, 'tournaments', 'cup1')));
  });

  it('rejects invalid tournament shapes', async () => {
    const db = testEnv.authenticatedContext(OWNER).firestore();
    await assertFails(
      setDoc(doc(db, 'tournaments', 'bad1'), {
        ...validTournament('bad1'),
        format: 't20',
      })
    );
    await assertFails(
      setDoc(doc(db, 'tournaments', 'bad2'), {
        ...validTournament('bad2'),
        teams: ['Only One'],
      })
    );
  });
});

function validLiveDoc(id: string, overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    matchId: id,
    status: 'live',
    teamA: 'Lions',
    teamB: 'Tigers',
    tournamentName: null,
    venue: null,
    formatLabel: 'T20 · 20 overs',
    tossText: null,
    innings: [],
    current: null,
    statusLine: 'Lions won the toss and chose to bat',
    resultText: null,
    startedAt: '2026-11-26T00:00:00.000Z',
    ownerUid: OWNER,
    updatedAtMs: 1764115200000,
    ...overrides,
  };
}

describe('live_matches/{matchId} (Live Spectating)', () => {
  it('anyone can read a live doc, signed out included', async () => {
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(setDoc(doc(ownerDb, 'live_matches', 'lm1'), validLiveDoc('lm1')));
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(getDoc(doc(anonDb, 'live_matches', 'lm1')));
  });

  it('only the owner can create, and only a valid shape', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(setDoc(doc(anonDb, 'live_matches', 'lm1'), validLiveDoc('lm1')));
    const otherDb = testEnv.authenticatedContext(OTHER).firestore();
    // Payload carries OWNER's uid but the caller is OTHER.
    await assertFails(setDoc(doc(otherDb, 'live_matches', 'lm1'), validLiveDoc('lm1')));
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    // Unknown status, extra field, oversized innings list, doc-id mismatch.
    await assertFails(
      setDoc(doc(ownerDb, 'live_matches', 'lm2'), validLiveDoc('lm2', { status: 'paused' }))
    );
    await assertFails(
      setDoc(doc(ownerDb, 'live_matches', 'lm3'), validLiveDoc('lm3', { junk: 'x' }))
    );
    await assertFails(
      setDoc(
        doc(ownerDb, 'live_matches', 'lm4'),
        validLiveDoc('lm4', { innings: [{}, {}, {}, {}, {}] })
      )
    );
    await assertFails(setDoc(doc(ownerDb, 'live_matches', 'lmX'), validLiveDoc('lmY')));
  });

  it('D-H1: another user cannot hijack a live doc by overwriting ownerUid', async () => {
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(setDoc(doc(ownerDb, 'live_matches', 'lm1'), validLiveDoc('lm1')));
    const otherDb = testEnv.authenticatedContext(OTHER).firestore();
    // The pre-fix combined create/update rule allowed exactly this:
    // the payload is self-consistent (OTHER's uid as ownerUid), but
    // the EXISTING document belongs to OWNER.
    await assertFails(
      setDoc(doc(otherDb, 'live_matches', 'lm1'), validLiveDoc('lm1', { ownerUid: OTHER }))
    );
    // And the hijack-then-delete chain is closed too.
    await assertFails(deleteDoc(doc(otherDb, 'live_matches', 'lm1')));
    // The owner can still update (owner unchanged) and delete.
    await assertSucceeds(
      setDoc(doc(ownerDb, 'live_matches', 'lm1'), validLiveDoc('lm1', { status: 'completed' }))
    );
    await assertSucceeds(deleteDoc(doc(ownerDb, 'live_matches', 'lm1')));
  });
});

function validPushSubscription(overrides: Record<string, unknown> = {}) {
  return {
    topics: ['match:lm1', 'team:Lions'],
    updatedAtMs: 1764115200000,
    ...overrides,
  };
}

function validPushEndpoint(overrides: Record<string, unknown> = {}) {
  return {
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc123',
    p256dh: 'B'.repeat(87),
    auth: 'a'.repeat(22),
    updatedAtMs: 1764115200000,
    ...overrides,
  };
}

describe('push_subscriptions/{id} (Web Push topics, Phase 5 + Bug Hunt 4 split)', () => {
  it('an anonymous viewer can create a valid topics doc and read it back by id', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(
      setDoc(doc(anonDb, 'push_subscriptions', 'sub1'), validPushSubscription())
    );
    await assertSucceeds(getDoc(doc(anonDb, 'push_subscriptions', 'sub1')));
  });

  it('create/update reject invalid shapes', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    // Extra field, the pre-split single-document shape (endpoint
    // material inline — the exact leak the split removes), too
    // many topics, oversized topic, non-positive timestamp.
    await assertFails(
      setDoc(doc(anonDb, 'push_subscriptions', 's1'), validPushSubscription({ junk: 'x' }))
    );
    await assertFails(
      setDoc(
        doc(anonDb, 'push_subscriptions', 's2'),
        validPushSubscription({
          endpoint: 'https://fcm.googleapis.com/fcm/send/abc123',
          p256dh: 'B'.repeat(87),
          auth: 'a'.repeat(22),
        })
      )
    );
    await assertFails(
      setDoc(
        doc(anonDb, 'push_subscriptions', 's3'),
        validPushSubscription({ topics: Array.from({ length: 21 }, (_, i) => `match:m${i}`) })
      )
    );
    await assertFails(
      setDoc(
        doc(anonDb, 'push_subscriptions', 's4'),
        validPushSubscription({ topics: [`team:${'x'.repeat(91)}`] })
      )
    );
    await assertFails(
      setDoc(doc(anonDb, 'push_subscriptions', 's5'), validPushSubscription({ updatedAtMs: 0 }))
    );
  });

  it('list and delete require a signed-in user (the scorer fan-out / cleanup)', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(
      setDoc(doc(anonDb, 'push_subscriptions', 'sub1'), validPushSubscription())
    );
    await assertFails(getDocs(collection(anonDb, 'push_subscriptions')));
    await assertFails(deleteDoc(doc(anonDb, 'push_subscriptions', 'sub1')));
    const scorerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(getDocs(collection(scorerDb, 'push_subscriptions')));
    await assertSucceeds(deleteDoc(doc(scorerDb, 'push_subscriptions', 'sub1')));
  });
});

describe('push_endpoints/{id} (Web Push capability, Bug Hunt 4 split)', () => {
  it('an anonymous viewer can create a valid endpoint doc and read it back by id', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(setDoc(doc(anonDb, 'push_endpoints', 'sub1'), validPushEndpoint()));
    await assertSucceeds(getDoc(doc(anonDb, 'push_endpoints', 'sub1')));
  });

  it('list is denied for everyone — no bulk harvest of push capability', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(setDoc(doc(anonDb, 'push_endpoints', 'sub1'), validPushEndpoint()));
    await assertFails(getDocs(collection(anonDb, 'push_endpoints')));
    const scorerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertFails(getDocs(collection(scorerDb, 'push_endpoints')));
  });

  it('create/update reject invalid shapes', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    // Extra field, non-https endpoint, topics smuggled into the
    // endpoint document, non-positive timestamp.
    await assertFails(
      setDoc(doc(anonDb, 'push_endpoints', 'e1'), validPushEndpoint({ junk: 'x' }))
    );
    await assertFails(
      setDoc(
        doc(anonDb, 'push_endpoints', 'e2'),
        validPushEndpoint({ endpoint: 'http://example.com/push' })
      )
    );
    await assertFails(
      setDoc(doc(anonDb, 'push_endpoints', 'e3'), validPushEndpoint({ topics: ['match:lm1'] }))
    );
    await assertFails(
      setDoc(doc(anonDb, 'push_endpoints', 'e4'), validPushEndpoint({ updatedAtMs: 0 }))
    );
  });

  it('delete is open (naming the doc requires the unguessable id)', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(setDoc(doc(anonDb, 'push_endpoints', 'sub1'), validPushEndpoint()));
    await assertSucceeds(deleteDoc(doc(anonDb, 'push_endpoints', 'sub1')));
  });
});

describe('default deny', () => {
  it('unknown collections are neither readable nor writable', async () => {
    const db = testEnv.authenticatedContext(OWNER).firestore();
    await assertFails(getDoc(doc(db, 'secrets', 'x')));
    await assertFails(setDoc(doc(db, 'secrets', 'x'), { a: 1 }));
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anonDb, 'anything', 'x')));
  });
});
