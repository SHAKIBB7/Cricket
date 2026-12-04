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
 *    Phase 3.1a: a listed scorer (uid in scorerUids) may read and
 *    update under the same validation, but never delete, change
 *    ownership, or edit scorerUids; the scoring claim may only
 *    be taken for oneself (clearing is owner-only); invalid
 *    scorerUids shapes are denied for everyone.
 *  - teams / tournaments / grounds: owner-only, shape-validated.
 *  - live_matches/{id}: world-readable; create/update/delete are
 *    owner-only with shape validation, and update additionally
 *    requires the EXISTING owner (D-H1 hijack regression).
 *    Phase 3.1a exception: a listed scorer who currently holds
 *    the match's scoring claim may create/update the snapshot
 *    as long as ownerUid stays the match owner's uid.
 *  - push_subscriptions/{id}: { topics, enc, updatedAtMs } —
 *    the subscription material encrypted to the server's wrap
 *    key (Bug Hunt 5 fix wave P: the Bug Hunt 4 split model was
 *    still enumerable — list returned doc ids and get was open —
 *    so fan-out moved server-side). Read (get+list) and delete
 *    are open BY DESIGN: contents are topics + ciphertext only,
 *    and the send route's 410-cleanup plus owner unsubscribe are
 *    unauthenticated; deletes are an availability trade-off.
 *  - push_endpoints/{id}: RETIRED by fix wave P — every access
 *    denied; orphaned legacy documents are unreachable.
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
  query,
  where,
  setDoc,
  deleteDoc,
} from 'firebase/firestore';
import { describe, it, beforeAll, afterAll, beforeEach } from 'vitest';

let testEnv: RulesTestEnvironment;

const OWNER = 'user-owner';
const OTHER = 'user-other';
const SCORER = 'user-scorer';
const SCORER2 = 'user-scorer-2';

function validProfile() {
  return {
    displayName: 'Test Owner',
    email: 'owner@example.com',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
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
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function validTeam(id: string) {
  return {
    id,
    userId: OWNER,
    name: 'Lions XI',
    players: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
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
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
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
    // A stand-in ciphertext: the rules bound only its size
    // (100..4096 chars), never its content.
    enc: 'e'.repeat(200),
    updatedAtMs: 1764115200000,
    ...overrides,
  };
}

describe('push_subscriptions/{id} (Web Push, encrypted model — Bug Hunt 5 fix wave P)', () => {
  it('an anonymous viewer can create a valid encrypted doc, read it back and list', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(
      setDoc(doc(anonDb, 'push_subscriptions', 'sub1'), validPushSubscription())
    );
    await assertSucceeds(getDoc(doc(anonDb, 'push_subscriptions', 'sub1')));
    // Public list is the server-side fan-out's read path: the
    // documents carry topics + ciphertext only.
    await assertSucceeds(getDocs(collection(anonDb, 'push_subscriptions')));
  });

  it('create/update reject invalid shapes', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    // Extra field; the pre-split single-document shape (endpoint
    // material inline); the split-model shape (topics only, no
    // enc — a legacy document may exist but cannot be written);
    // enc too short / too long; too many topics; non-positive
    // timestamp; far-future timestamp (Bug Hunt 5 D5-6: the
    // updatedAtMs upper bound is now enforced).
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
    const { enc: _omitted, ...splitModelShape } = validPushSubscription();
    await assertFails(setDoc(doc(anonDb, 'push_subscriptions', 's3'), splitModelShape));
    await assertFails(
      setDoc(doc(anonDb, 'push_subscriptions', 's4'), validPushSubscription({ enc: 'short' }))
    );
    await assertFails(
      setDoc(
        doc(anonDb, 'push_subscriptions', 's5'),
        validPushSubscription({ enc: 'e'.repeat(4097) })
      )
    );
    await assertFails(
      setDoc(
        doc(anonDb, 'push_subscriptions', 's6'),
        validPushSubscription({ topics: Array.from({ length: 21 }, (_, i) => `match:m${i}`) })
      )
    );
    await assertFails(
      setDoc(doc(anonDb, 'push_subscriptions', 's7'), validPushSubscription({ updatedAtMs: 0 }))
    );
    await assertFails(
      setDoc(
        doc(anonDb, 'push_subscriptions', 's8'),
        validPushSubscription({ updatedAtMs: Date.now() + 600_000 })
      )
    );
  });

  it('the joined-topics bound constrains the TOTAL, not each topic (Bug Hunt 5 D5-6)', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    // The pre-fix suite pinned a single 91-char team topic as
    // REJECTED — a false pin: neither the old nor the new rules
    // ever bounded a single topic (per-topic bounds live in the
    // clients and the send route). A lone long topic whose joined
    // size is within 1819 is accepted…
    await assertSucceeds(
      setDoc(
        doc(anonDb, 'push_subscriptions', 's9'),
        validPushSubscription({ topics: [`team:${'x'.repeat(91)}`] })
      )
    );
    // …while 20 such topics blow the joined bound (20×91 + 19
    // separators = 1839 > 1819) and are rejected.
    await assertFails(
      setDoc(
        doc(anonDb, 'push_subscriptions', 's10'),
        validPushSubscription({
          topics: Array.from({ length: 20 }, () => `team:${'x'.repeat(86)}`),
        })
      )
    );
  });

  it('delete is open by design (route 410-cleanup + owner unsubscribe are unauthenticated)', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(
      setDoc(doc(anonDb, 'push_subscriptions', 'sub1'), validPushSubscription())
    );
    await assertSucceeds(deleteDoc(doc(anonDb, 'push_subscriptions', 'sub1')));
  });
});

describe('push_endpoints/{id} (RETIRED by Bug Hunt 5 fix wave P)', () => {
  it('every access is denied — orphaned legacy documents are unreachable', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    const legacyShape = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc123',
      p256dh: 'B'.repeat(87),
      auth: 'a'.repeat(22),
      updatedAtMs: 1764115200000,
    };
    await assertFails(setDoc(doc(anonDb, 'push_endpoints', 'sub1'), legacyShape));
    await assertFails(getDoc(doc(anonDb, 'push_endpoints', 'sub1')));
    await assertFails(getDocs(collection(anonDb, 'push_endpoints')));
    await assertFails(deleteDoc(doc(anonDb, 'push_endpoints', 'sub1')));
    const scorerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertFails(setDoc(doc(scorerDb, 'push_endpoints', 'sub1'), legacyShape));
    await assertFails(getDoc(doc(scorerDb, 'push_endpoints', 'sub1')));
    await assertFails(getDocs(collection(scorerDb, 'push_endpoints')));
    await assertFails(deleteDoc(doc(scorerDb, 'push_endpoints', 'sub1')));
  });
});

describe('matches/{id} multi-scorer sharing (Phase 3.1a)', () => {
  async function seedSharedMatch(overrides: Record<string, unknown> = {}) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(
        doc(db, 'matches', 'shared1'),
        validMatch('shared1', { scorerUids: [SCORER, SCORER2], ...overrides })
      );
    });
  }

  it('a listed scorer can read a private shared match; an unlisted user cannot', async () => {
    await seedSharedMatch();
    const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
    await assertSucceeds(getDoc(doc(scorerDb, 'matches', 'shared1')));
    // The shared pull query (array-contains) is admitted too.
    await assertSucceeds(
      getDocs(query(collection(scorerDb, 'matches'), where('scorerUids', 'array-contains', SCORER)))
    );
    const otherDb = testEnv.authenticatedContext(OTHER).firestore();
    await assertFails(getDoc(doc(otherDb, 'matches', 'shared1')));
  });

  it('a listed scorer can update the match under the same validation', async () => {
    await seedSharedMatch();
    const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
    await assertSucceeds(
      setDoc(
        doc(scorerDb, 'matches', 'shared1'),
        validMatch('shared1', { scorerUids: [SCORER, SCORER2], status: 'COMPLETED' })
      )
    );
    // …but the schema validation still applies to them.
    await assertFails(
      setDoc(
        doc(scorerDb, 'matches', 'shared1'),
        validMatch('shared1', { scorerUids: [SCORER, SCORER2], totalOvers: 200 })
      )
    );
  });

  it('an unlisted user cannot update a shared match', async () => {
    await seedSharedMatch();
    const otherDb = testEnv.authenticatedContext(OTHER).firestore();
    await assertFails(
      setDoc(doc(otherDb, 'matches', 'shared1'), validMatch('shared1', { scorerUids: [SCORER, SCORER2] }))
    );
  });

  it('a listed scorer cannot delete the match', async () => {
    await seedSharedMatch();
    const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
    await assertFails(deleteDoc(doc(scorerDb, 'matches', 'shared1')));
  });

  it('a listed scorer cannot change ownership, id or createdAt', async () => {
    await seedSharedMatch();
    const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
    await assertFails(
      setDoc(
        doc(scorerDb, 'matches', 'shared1'),
        validMatch('shared1', { scorerUids: [SCORER, SCORER2], userId: SCORER })
      )
    );
    await assertFails(
      setDoc(
        doc(scorerDb, 'matches', 'shared1'),
        validMatch('shared1', { scorerUids: [SCORER, SCORER2], createdAt: '2027-01-01T00:00:00.000Z' })
      )
    );
  });

  it('a listed scorer cannot modify scorerUids (add, remove, or drop the key)', async () => {
    await seedSharedMatch();
    const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
    await assertFails(
      setDoc(
        doc(scorerDb, 'matches', 'shared1'),
        validMatch('shared1', { scorerUids: [SCORER, SCORER2, OTHER] })
      )
    );
    await assertFails(
      setDoc(doc(scorerDb, 'matches', 'shared1'), validMatch('shared1', { scorerUids: [SCORER] }))
    );
    await assertFails(
      setDoc(doc(scorerDb, 'matches', 'shared1'), validMatch('shared1'))
    );
  });

  it('claim: a scorer may take the claim for themself, not hand it to another, not clear it', async () => {
    await seedSharedMatch();
    const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
    // Take the claim.
    await assertSucceeds(
      setDoc(
        doc(scorerDb, 'matches', 'shared1'),
        validMatch('shared1', {
          scorerUids: [SCORER, SCORER2],
          activeScorerUid: SCORER,
          activeScorerClaimedAt: '2026-12-04T01:00:00.000Z',
        })
      )
    );
    // Hand it to someone else: denied.
    await assertFails(
      setDoc(
        doc(scorerDb, 'matches', 'shared1'),
        validMatch('shared1', { scorerUids: [SCORER, SCORER2], activeScorerUid: SCORER2 })
      )
    );
    // Clear it to null: owner-only, denied for the scorer.
    await assertFails(
      setDoc(
        doc(scorerDb, 'matches', 'shared1'),
        validMatch('shared1', { scorerUids: [SCORER, SCORER2], activeScorerUid: null })
      )
    );
    // The other listed scorer may take it over (the hand-off).
    const scorer2Db = testEnv.authenticatedContext(SCORER2).firestore();
    await assertSucceeds(
      setDoc(
        doc(scorer2Db, 'matches', 'shared1'),
        validMatch('shared1', { scorerUids: [SCORER, SCORER2], activeScorerUid: SCORER2 })
      )
    );
  });

  it('the owner manages scorerUids and clears the claim freely', async () => {
    await seedSharedMatch({ activeScorerUid: SCORER });
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(
      setDoc(
        doc(ownerDb, 'matches', 'shared1'),
        validMatch('shared1', { scorerUids: [SCORER2], activeScorerUid: null })
      )
    );
    await assertSucceeds(
      setDoc(doc(ownerDb, 'matches', 'shared1'), validMatch('shared1', { scorerUids: [] }))
    );
  });

  it('invalid scorerUids shapes are denied for owner writes too', async () => {
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    // 11 entries (cap is 10).
    await assertFails(
      setDoc(
        doc(ownerDb, 'matches', 'bad1'),
        validMatch('bad1', {
          scorerUids: Array.from({ length: 11 }, (_, i) => `user-${i}`),
        })
      )
    );
    // Non-string element: join() coerces it, so the shape
    // guard admits the document — but `in` is type-strict, so
    // the numeric element is inert: the string uid '123' is
    // NOT admitted as a scorer on the private match.
    await assertSucceeds(
      setDoc(doc(ownerDb, 'matches', 'bad2'), validMatch('bad2', { scorerUids: [123] }))
    );
    const numericUidDb = testEnv.authenticatedContext('123').firestore();
    await assertFails(getDoc(doc(numericUidDb, 'matches', 'bad2')));
    // Not a list at all.
    await assertFails(
      setDoc(doc(ownerDb, 'matches', 'bad3'), validMatch('bad3', { scorerUids: SCORER }))
    );
    // Oversized uid inside the list blows the joined bound.
    await assertFails(
      setDoc(
        doc(ownerDb, 'matches', 'bad4'),
        validMatch('bad4', { scorerUids: ['x'.repeat(2000)] })
      )
    );
    // A valid list at the cap is fine.
    await assertSucceeds(
      setDoc(
        doc(ownerDb, 'matches', 'ok1'),
        validMatch('ok1', {
          scorerUids: Array.from({ length: 10 }, (_, i) => `user-${i}`),
        })
      )
    );
  });

  it('live publishing: only the claim-holding scorer may publish for the owner', async () => {
    await seedSharedMatch({ activeScorerUid: SCORER });
    const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
    // Claim holder publishes, keeping the match owner's uid.
    await assertSucceeds(
      setDoc(doc(scorerDb, 'live_matches', 'shared1'), validLiveDoc('shared1'))
    );
    await assertSucceeds(
      setDoc(
        doc(scorerDb, 'live_matches', 'shared1'),
        validLiveDoc('shared1', { statusLine: 'Lions 24/0 after 3 overs' })
      )
    );
    // …but may not re-attribute the broadcast to themself.
    await assertFails(
      setDoc(
        doc(scorerDb, 'live_matches', 'shared1'),
        validLiveDoc('shared1', { ownerUid: SCORER })
      )
    );
    // A listed scorer WITHOUT the claim may not publish.
    const scorer2Db = testEnv.authenticatedContext(SCORER2).firestore();
    await assertFails(
      setDoc(doc(scorer2Db, 'live_matches', 'shared1'), validLiveDoc('shared1'))
    );
    // Nor may an unlisted user, nor the scorer delete the doc.
    const otherDb = testEnv.authenticatedContext(OTHER).firestore();
    await assertFails(
      setDoc(doc(otherDb, 'live_matches', 'shared1'), validLiveDoc('shared1'))
    );
    await assertFails(deleteDoc(doc(scorerDb, 'live_matches', 'shared1')));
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
