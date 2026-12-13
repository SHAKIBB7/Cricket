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
 *    validated; delete is owner-only (audit 2026-12-05 #25-prep —
 *    it was deny-for-everyone before, which made in-product
 *    account erasure impossible).
 *  - matches/{id}: public matches are world-readable, private ones
 *    are owner-only; writes are owner-only and shape-validated.
 *    Phase 3.1a: a listed scorer may read and update under the
 *    same validation, but never delete or change ownership.
 *    Audit 2026-12-05 #4: a scorer write must also leave
 *    isPublic unchanged, and content may change only while the
 *    scorer holds the claim.
 *    Wave R2 (audit #6/#12): the scorer list and the claim MOVED
 *    off the match document into matches/{id}/sharing/state —
 *    the match document no longer admits the sharing keys at
 *    all, scorer membership/claim are read from the subdocument,
 *    and #4 is widened to EVERY mutable match field. The
 *    subdocument has its own matrix: owner reads/writes, listed
 *    scorers read + move only the claim, and a signed-in
 *    stranger may perform exactly one blind JOIN write
 *    (arrayUnion of their own uid + the invite token presented
 *    as joinToken).
 *  - matches/{id}/eventChunks/{chunkId} (Wave Y2, audit #10):
 *    the match's event log in 100-event version-range slices.
 *    Reads mirror the parent match (public ∨ owner ∨ listed
 *    scorer); writes/deletes belong to the owner or the
 *    claim-holding scorer; the range grid (fromVersion % 100
 *    == 1, toVersion == fromVersion + 99), the ≤100-event cap
 *    and the +5 min updatedAtMs clock bound are validated.
 *  - teams / tournaments / grounds: owner-only, shape-validated.
 *  - live_matches/{id}: world-readable; create/update/delete are
 *    owner-only with shape validation, and update additionally
 *    requires the EXISTING owner (D-H1 hijack regression).
 *    Phase 3.1a exception: a listed scorer who currently holds
 *    the match's scoring claim may create/update the snapshot
 *    as long as ownerUid stays the match owner's uid.
 *    Audit 2026-12-05 #2: updatedAtMs may not run more than
 *    5 minutes ahead of the server clock (create AND update).
 *    Audit 2026-12-05 #3: when the match document exists, only
 *    its owner or claim-holding scorer may CREATE the live doc
 *    (broadcast squatting); with no match document yet, the
 *    asserting owner may still create (offline-first).
 *  - push_subscriptions/{id}: { topics, enc, updatedAtMs } plus
 *    optional lang ('en'|'bn' only — Wave S #15) —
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
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  setDoc,
  updateDoc,
  deleteDoc,
  arrayUnion,
  deleteField,
} from 'firebase/firestore';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';

let testEnv: RulesTestEnvironment;

const OWNER = 'user-owner';
const OTHER = 'user-other';
const SCORER = 'user-scorer';
const SCORER2 = 'user-scorer-2';
const STRANGER_UID = 'user-stranger';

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

/** Seeds matches/{matchId}/sharing/state with rules disabled. */
async function seedSharingState(
  matchId: string,
  state: Record<string, unknown>,
) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'matches', matchId, 'sharing', 'state'), state);
  });
}

function sharingStateRef(db: any, matchId: string) {
  return doc(db, 'matches', matchId, 'sharing', 'state');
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

  it('audit #25-prep: the owner may delete their own profile (account-deletion prep)', async () => {
    const db = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(setDoc(doc(db, 'users', OWNER), validProfile()));
    await assertSucceeds(deleteDoc(doc(db, 'users', OWNER)));
  });

  it("audit #25-prep: nobody else may delete a user's profile", async () => {
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(setDoc(doc(ownerDb, 'users', OWNER), validProfile()));
    const otherDb = testEnv.authenticatedContext(OTHER).firestore();
    await assertFails(deleteDoc(doc(otherDb, 'users', OWNER)));
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(deleteDoc(doc(anonDb, 'users', OWNER)));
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


function validLiveTournamentDoc(id: string, overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    tournamentId: id,
    ownerUid: OWNER,
    name: 'Weekend Cup',
    format: 'league',
    matchOvers: 20,
    teams: ['Lions', 'Tigers'],
    fixtures: [
      {
        id: 'f1',
        round: 1,
        stage: 'league',
        homeTeam: 'Lions',
        awayTeam: 'Tigers',
        scheduledAt: '2026-12-20T08:00:00.000Z',
        venue: 'Narsingdi Stadium',
        status: 'scheduled',
      },
    ],
    standings: [
      { team: 'Lions', played: 1, wins: 1, losses: 0, ties: 0, points: 2, netRunRate: 0.5 },
    ],
    leaders: { batting: [], bowling: [], mvp: [] },
    updatedAtMs: Date.now(),
    ...overrides,
  };
}

describe('live_tournaments/{tournamentId} (Tournament Centre Phase 1)', () => {
  it('anyone can read a published tournament, signed out included', async () => {
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(
      setDoc(doc(ownerDb, 'live_tournaments', 'lt1'), validLiveTournamentDoc('lt1'))
    );
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(getDoc(doc(anonDb, 'live_tournaments', 'lt1')));
  });

  it('only the owner can create, and only a valid shape', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(
      setDoc(doc(anonDb, 'live_tournaments', 'lt1'), validLiveTournamentDoc('lt1'))
    );
    const otherDb = testEnv.authenticatedContext(OTHER).firestore();
    await assertFails(
      setDoc(doc(otherDb, 'live_tournaments', 'lt1'), validLiveTournamentDoc('lt1'))
    );
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertFails(
      setDoc(
        doc(ownerDb, 'live_tournaments', 'lt2'),
        validLiveTournamentDoc('lt2', { junk: 'x' })
      )
    );
    await assertFails(
      setDoc(
        doc(ownerDb, 'live_tournaments', 'lt3'),
        validLiveTournamentDoc('lt3', { fixtures: Array(201).fill({}) })
      )
    );
    await assertFails(
      setDoc(doc(ownerDb, 'live_tournaments', 'ltX'), validLiveTournamentDoc('ltY'))
    );
    await assertFails(
      setDoc(
        doc(ownerDb, 'live_tournaments', 'lt4'),
        validLiveTournamentDoc('lt4', { updatedAtMs: Date.now() + 60 * 60 * 1000 })
      )
    );
  });

  it('another user cannot hijack or delete a published tournament', async () => {
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(
      setDoc(doc(ownerDb, 'live_tournaments', 'lt1'), validLiveTournamentDoc('lt1'))
    );
    const otherDb = testEnv.authenticatedContext(OTHER).firestore();
    await assertFails(
      setDoc(
        doc(otherDb, 'live_tournaments', 'lt1'),
        validLiveTournamentDoc('lt1', { ownerUid: OTHER })
      )
    );
    await assertFails(deleteDoc(doc(otherDb, 'live_tournaments', 'lt1')));
    await assertSucceeds(
      setDoc(
        doc(ownerDb, 'live_tournaments', 'lt1'),
        validLiveTournamentDoc('lt1', { champion: 'Lions' })
      )
    );
    await assertSucceeds(deleteDoc(doc(ownerDb, 'live_tournaments', 'lt1')));
  });
  it('Phase 4: optional squads list admitted within bound, rejected beyond', async () => {
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    const squad = {
      team: 'Lions',
      captain: 'Rahim',
      players: [{ name: 'Rahim', captain: true, matches: 1 }],
    };
    await assertSucceeds(
      setDoc(
        doc(ownerDb, 'live_tournaments', 'lt5'),
        validLiveTournamentDoc('lt5', { squads: [squad] })
      )
    );
    await assertFails(
      setDoc(
        doc(ownerDb, 'live_tournaments', 'lt6'),
        validLiveTournamentDoc('lt6', { squads: Array(33).fill(squad) })
      )
    );
    await assertFails(
      setDoc(
        doc(ownerDb, 'live_tournaments', 'lt7'),
        validLiveTournamentDoc('lt7', { squads: 'not-a-list' })
      )
    );
  });
});

describe('live_matches hardening (audit 2026-12-05 #2 + #3)', () => {
  it('#2: a far-future updatedAtMs is denied on create and update; honest skew is fine', async () => {
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    // +1h on create: denied.
    await assertFails(
      setDoc(
        doc(ownerDb, 'live_matches', 'fut1'),
        validLiveDoc('fut1', { updatedAtMs: Date.now() + 3_600_000 })
      )
    );
    // Within the +5 min skew allowance: allowed.
    await assertSucceeds(
      setDoc(
        doc(ownerDb, 'live_matches', 'fut2'),
        validLiveDoc('fut2', { updatedAtMs: Date.now() + 240_000 })
      )
    );
    // An honest create followed by a future-dated UPDATE: denied.
    await assertSucceeds(setDoc(doc(ownerDb, 'live_matches', 'fut3'), validLiveDoc('fut3')));
    await assertFails(
      setDoc(
        doc(ownerDb, 'live_matches', 'fut3'),
        validLiveDoc('fut3', { updatedAtMs: Date.now() + 3_600_000 })
      )
    );
    // …while an honest update (Date.now()) still succeeds.
    await assertSucceeds(
      setDoc(
        doc(ownerDb, 'live_matches', 'fut3'),
        validLiveDoc('fut3', { updatedAtMs: Date.now(), statusLine: 'Lions 10/0' })
      )
    );
  });

  async function seedMatchDoc(id: string, overrides: Record<string, unknown> = {}) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'matches', id), validMatch(id, overrides));
    });
  }

  it('#3: with a match doc in the cloud, a stranger cannot pre-create its live doc', async () => {
    await seedMatchDoc('sq1');
    const strangerDb = testEnv.authenticatedContext(OTHER).firestore();
    // Squatting under the stranger's own uid…
    await assertFails(
      setDoc(doc(strangerDb, 'live_matches', 'sq1'), validLiveDoc('sq1', { ownerUid: OTHER }))
    );
    // …or asserting the real owner's uid — both denied now.
    await assertFails(setDoc(doc(strangerDb, 'live_matches', 'sq1'), validLiveDoc('sq1')));
    // The owner themself can still open the broadcast.
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(setDoc(doc(ownerDb, 'live_matches', 'sq1'), validLiveDoc('sq1')));
  });

  it('#3: the claim-holding scorer may create for an existing match; a non-holding scorer may not', async () => {
    // Wave R2: membership + claim live on the sharing/state
    // subdocument now — seed it there, not on the match doc.
    await seedMatchDoc('sq2');
    await seedSharingState('sq2', { scorerUids: [SCORER, SCORER2], activeScorerUid: SCORER });
    const holderDb = testEnv.authenticatedContext(SCORER).firestore();
    await assertSucceeds(setDoc(doc(holderDb, 'live_matches', 'sq2'), validLiveDoc('sq2')));
    await seedMatchDoc('sq3');
    await seedSharingState('sq3', { scorerUids: [SCORER, SCORER2], activeScorerUid: SCORER });
    const nonHolderDb = testEnv.authenticatedContext(SCORER2).firestore();
    await assertFails(setDoc(doc(nonHolderDb, 'live_matches', 'sq3'), validLiveDoc('sq3')));
  });

  it('#3: with NO match doc in the cloud, the asserting owner may still create (offline-first)', async () => {
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(setDoc(doc(ownerDb, 'live_matches', 'ghost1'), validLiveDoc('ghost1')));
    // But asserting SOMEONE ELSE's uid is still denied there.
    const otherDb = testEnv.authenticatedContext(OTHER).firestore();
    await assertFails(setDoc(doc(otherDb, 'live_matches', 'ghost2'), validLiveDoc('ghost2')));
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

  it('Wave S #15: optional lang is admitted only as exactly en/bn', async () => {
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(
      setDoc(doc(anonDb, 'push_subscriptions', 'lang-en'), validPushSubscription({ lang: 'en' }))
    );
    await assertSucceeds(
      setDoc(doc(anonDb, 'push_subscriptions', 'lang-bn'), validPushSubscription({ lang: 'bn' }))
    );
    // A non-string lang and an unsupported language both deny.
    await assertFails(
      setDoc(doc(anonDb, 'push_subscriptions', 'lang-num'), validPushSubscription({ lang: 5 }))
    );
    await assertFails(
      setDoc(doc(anonDb, 'push_subscriptions', 'lang-fr'), validPushSubscription({ lang: 'fr' }))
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

describe('matches/{id} multi-scorer sharing (Phase 3.1a → Wave R2 subdocument)', () => {
  // Wave R2: the match document carries NO sharing fields. The
  // list + claim live on matches/shared1/sharing/state.
  async function seedSharedMatch(stateOverrides: Record<string, unknown> = {}) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'matches', 'shared1'), validMatch('shared1'));
      await setDoc(doc(db, 'matches', 'shared1', 'sharing', 'state'), {
        scorerUids: [SCORER, SCORER2],
        ...stateOverrides,
      });
    });
  }

  it('a listed scorer can read a private shared match; an unlisted user cannot', async () => {
    await seedSharedMatch();
    const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
    await assertSucceeds(getDoc(doc(scorerDb, 'matches', 'shared1')));
    const otherDb = testEnv.authenticatedContext(OTHER).firestore();
    await assertFails(getDoc(doc(otherDb, 'matches', 'shared1')));
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anonDb, 'matches', 'shared1')));
  });

  it('shared discovery: the sharing collection-group query is admitted for a listed scorer', async () => {
    await seedSharedMatch();
    const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
    const snap = await assertSucceeds(
      getDocs(
        query(
          collectionGroup(scorerDb, 'sharing'),
          where('scorerUids', 'array-contains', SCORER)
        )
      )
    );
    expect(snap.size).toBe(1);
    // …but the matches LIST rule has no scorer branch (get/list
    // split): a scorer cannot list match documents directly.
    await assertFails(getDocs(collection(scorerDb, 'matches')));
  });

  it('the match document no longer admits sharing keys — for anyone', async () => {
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertFails(
      setDoc(doc(ownerDb, 'matches', 'legacy1'), validMatch('legacy1', { scorerUids: [SCORER] }))
    );
    await assertFails(
      setDoc(doc(ownerDb, 'matches', 'legacy2'), validMatch('legacy2', { activeScorerUid: SCORER }))
    );
    await assertFails(
      setDoc(
        doc(ownerDb, 'matches', 'legacy3'),
        validMatch('legacy3', { activeScorerClaimedAt: '2026-12-04T01:00:00.000Z' })
      )
    );
  });

  it('a listed scorer HOLDING THE CLAIM (per the subdoc) can update content under the same validation', async () => {
    await seedSharedMatch({ activeScorerUid: SCORER });
    const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
    await assertSucceeds(
      setDoc(doc(scorerDb, 'matches', 'shared1'), validMatch('shared1', { status: 'COMPLETED' }))
    );
    // …but the schema validation still applies to them.
    await assertFails(
      setDoc(doc(scorerDb, 'matches', 'shared1'), validMatch('shared1', { totalOvers: 200 }))
    );
  });

  it('audit #4 + R2 widening: WITHOUT the claim a scorer can change NO mutable match field', async () => {
    await seedSharedMatch();
    const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
    // The R1 content set…
    await assertFails(
      setDoc(doc(scorerDb, 'matches', 'shared1'), validMatch('shared1', { status: 'COMPLETED' }))
    );
    await assertFails(
      setDoc(doc(scorerDb, 'matches', 'shared1'), validMatch('shared1', { teamA: 'Sharks' }))
    );
    await assertFails(
      setDoc(doc(scorerDb, 'matches', 'shared1'), validMatch('shared1', { totalOvers: 50 }))
    );
    await assertFails(
      setDoc(
        doc(scorerDb, 'matches', 'shared1'),
        validMatch('shared1', { scorecard_data: { innings: [] } })
      )
    );
    await assertFails(
      setDoc(
        doc(scorerDb, 'matches', 'shared1'),
        validMatch('shared1', { updatedAt: '2027-06-01T00:00:00.000Z' })
      )
    );
    // …and the fields R1 left out, now claim-gated too (the R2
    // widening): toss, venue, innings pointer, target.
    await assertFails(
      setDoc(doc(scorerDb, 'matches', 'shared1'), validMatch('shared1', { tossWinner: 'Tigers' }))
    );
    await assertFails(
      setDoc(doc(scorerDb, 'matches', 'shared1'), validMatch('shared1', { tossDecision: 'Bowling' }))
    );
    await assertFails(
      setDoc(doc(scorerDb, 'matches', 'shared1'), validMatch('shared1', { venue: 'Elsewhere' }))
    );
    await assertFails(
      setDoc(doc(scorerDb, 'matches', 'shared1'), validMatch('shared1', { currentInnings: 2 }))
    );
    await assertFails(
      setDoc(doc(scorerDb, 'matches', 'shared1'), validMatch('shared1', { targetScore: 180 }))
    );
    // And while ANOTHER scorer holds the claim, this scorer is
    // just as locked out of content.
    await seedSharedMatch({ activeScorerUid: SCORER2 });
    await assertFails(
      setDoc(doc(scorerDb, 'matches', 'shared1'), validMatch('shared1', { status: 'COMPLETED' }))
    );
  });

  it('audit #4: a listed scorer cannot flip isPublic — with or without the claim', async () => {
    await seedSharedMatch();
    const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
    await assertFails(
      setDoc(doc(scorerDb, 'matches', 'shared1'), validMatch('shared1', { isPublic: true }))
    );
    await seedSharedMatch({ activeScorerUid: SCORER });
    await assertFails(
      setDoc(doc(scorerDb, 'matches', 'shared1'), validMatch('shared1', { isPublic: true }))
    );
  });

  it('an unlisted user cannot update a shared match; a listed scorer cannot delete it', async () => {
    await seedSharedMatch();
    const otherDb = testEnv.authenticatedContext(OTHER).firestore();
    await assertFails(setDoc(doc(otherDb, 'matches', 'shared1'), validMatch('shared1')));
    const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
    await assertFails(deleteDoc(doc(scorerDb, 'matches', 'shared1')));
  });

  it('a listed scorer cannot change ownership, id or createdAt (even holding the claim)', async () => {
    await seedSharedMatch({ activeScorerUid: SCORER });
    const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
    await assertFails(
      setDoc(doc(scorerDb, 'matches', 'shared1'), validMatch('shared1', { userId: SCORER }))
    );
    await assertFails(
      setDoc(
        doc(scorerDb, 'matches', 'shared1'),
        validMatch('shared1', { createdAt: '2027-01-01T00:00:00.000Z' })
      )
    );
  });

  it('the owner still manages the match freely (no sharing keys involved)', async () => {
    await seedSharedMatch({ activeScorerUid: SCORER });
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(
      setDoc(doc(ownerDb, 'matches', 'shared1'), validMatch('shared1', { isPublic: true }))
    );
    await assertSucceeds(deleteDoc(doc(ownerDb, 'matches', 'shared1')));
  });

  it('live publishing: only the claim-holding scorer (per the subdoc) may publish for the owner', async () => {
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
      setDoc(doc(scorerDb, 'live_matches', 'shared1'), validLiveDoc('shared1', { ownerUid: SCORER }))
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

describe('matches/{id}/sharing/state (Wave R2)', () => {
  const TOKEN = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';

  async function seedMatchOnly(id = 'shared1') {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'matches', id), validMatch(id));
    });
  }

  async function seedState(
    state: Record<string, unknown> = { scorerUids: [SCORER, SCORER2] },
    id = 'shared1',
  ) {
    await seedMatchOnly(id);
    await seedSharingState(id, state);
  }

  it('create: only the parent-match owner; joinToken may not be pre-set', async () => {
    await seedMatchOnly();
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(
      setDoc(sharingStateRef(ownerDb, 'shared1'), { scorerUids: [SCORER] })
    );
    // A TRUE create by anyone else (fresh match, no state yet)
    // is denied — tested on separate matches, because a setDoc
    // against the state the owner just created is an UPDATE,
    // and a zero-diff update is admissible by design.
    await seedMatchOnly('fresh1');
    const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
    await assertFails(
      setDoc(sharingStateRef(scorerDb, 'fresh1'), { scorerUids: [SCORER] })
    );
    await seedMatchOnly('fresh2');
    const otherDb = testEnv.authenticatedContext(OTHER).firestore();
    await assertFails(
      setDoc(sharingStateRef(otherDb, 'fresh2'), { scorerUids: [OTHER] })
    );
    // joinToken may not be pre-set even by the owner (fresh3
    // keeps this a create, not an update).
    await seedMatchOnly('fresh3');
    await assertFails(
      setDoc(sharingStateRef(ownerDb, 'fresh3'), { scorerUids: [], joinToken: TOKEN })
    );
  });

  it('read: owner + listed scorers only; a missing state reads as denied for strangers', async () => {
    await seedState();
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(getDoc(sharingStateRef(ownerDb, 'shared1')));
    const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
    await assertSucceeds(getDoc(sharingStateRef(scorerDb, 'shared1')));
    const otherDb = testEnv.authenticatedContext(OTHER).firestore();
    await assertFails(getDoc(sharingStateRef(otherDb, 'shared1')));
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(sharingStateRef(anonDb, 'shared1')));
    // Missing state: the parent owner may still read (→ not
    // exists, which the client treats as "no sharing")…
    await seedMatchOnly('nostate1');
    await assertSucceeds(getDoc(sharingStateRef(ownerDb, 'nostate1')));
    // …a stranger may not even probe for its existence.
    await assertFails(getDoc(sharingStateRef(otherDb, 'nostate1')));
  });

  it('owner writes: manages the list, rotates the token, clears a stale joinToken — but cannot SET joinToken', async () => {
    await seedState({ scorerUids: [SCORER], inviteToken: TOKEN, joinToken: TOKEN });
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    // Rotate + shrink the list + clear the stale join proof in
    // one full-state write (the client's shape).
    await assertSucceeds(
      setDoc(sharingStateRef(ownerDb, 'shared1'), {
        scorerUids: [],
        inviteToken: 'f'.repeat(40),
      })
    );
    // Setting a NEW joinToken value is the join branch's alone.
    await seedState({ scorerUids: [SCORER], inviteToken: TOKEN });
    await assertFails(
      setDoc(sharingStateRef(ownerDb, 'shared1'), {
        scorerUids: [SCORER],
        inviteToken: TOKEN,
        joinToken: 'e'.repeat(40),
      })
    );
  });

  it('scorer writes: claim fields only — take for self, never hand over, never clear, never touch list/token', async () => {
    await seedState({ scorerUids: [SCORER, SCORER2], inviteToken: TOKEN });
    const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
    // Take the claim (the client's updateDoc shape).
    await assertSucceeds(
      updateDoc(sharingStateRef(scorerDb, 'shared1'), {
        activeScorerUid: SCORER,
        activeScorerClaimedAt: 1765000000000,
      })
    );
    // Hand it to someone else: denied.
    await assertFails(
      updateDoc(sharingStateRef(scorerDb, 'shared1'), { activeScorerUid: SCORER2 })
    );
    // Clear it to null: owner-only, denied.
    await assertFails(
      updateDoc(sharingStateRef(scorerDb, 'shared1'), { activeScorerUid: null })
    );
    // Touch the list: denied.
    await assertFails(
      updateDoc(sharingStateRef(scorerDb, 'shared1'), { scorerUids: [SCORER] })
    );
    // Touch the invite token: denied.
    await assertFails(
      updateDoc(sharingStateRef(scorerDb, 'shared1'), { inviteToken: 'f'.repeat(40) })
    );
    // Set a joinToken: denied (only the join branch writes it).
    await assertFails(
      updateDoc(sharingStateRef(scorerDb, 'shared1'), { joinToken: TOKEN })
    );
    // The other listed scorer may take the claim over (hand-off).
    const scorer2Db = testEnv.authenticatedContext(SCORER2).firestore();
    await assertSucceeds(
      updateDoc(sharingStateRef(scorer2Db, 'shared1'), {
        activeScorerUid: SCORER2,
        activeScorerClaimedAt: 1765000001000,
      })
    );
  });

  it('scorer claim write may clear a stale joinToken (the client always clears it)', async () => {
    await seedState({ scorerUids: [SCORER], inviteToken: TOKEN, joinToken: TOKEN });
    const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
    await assertSucceeds(
      updateDoc(sharingStateRef(scorerDb, 'shared1'), {
        activeScorerUid: SCORER,
        activeScorerClaimedAt: 1765000000000,
        joinToken: deleteField(),
      })
    );
  });

  it('invalid state shapes are denied for owner writes too', async () => {
    await seedMatchOnly();
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    // 11 entries (cap is 10).
    await assertFails(
      setDoc(sharingStateRef(ownerDb, 'shared1'), {
        scorerUids: Array.from({ length: 11 }, (_, i) => `user-${i}`),
      })
    );
    // Not a list at all.
    await assertFails(
      setDoc(sharingStateRef(ownerDb, 'shared1'), { scorerUids: SCORER })
    );
    // Oversized uid blows the joined bound.
    await assertFails(
      setDoc(sharingStateRef(ownerDb, 'shared1'), { scorerUids: ['x'.repeat(2000)] })
    );
    // claimedAt must be an epoch-ms NUMBER on the subdoc.
    await assertFails(
      setDoc(sharingStateRef(ownerDb, 'shared1'), {
        scorerUids: [],
        activeScorerUid: SCORER,
        activeScorerClaimedAt: '2026-12-04T01:00:00.000Z',
      })
    );
    // Unknown keys are not admitted.
    await assertFails(
      setDoc(sharingStateRef(ownerDb, 'shared1'), { scorerUids: [], junk: 1 })
    );
    // A token below the length floor is not a token.
    await assertFails(
      setDoc(sharingStateRef(ownerDb, 'shared1'), { scorerUids: [], inviteToken: 'short' })
    );
    // A valid state at the cap is fine. Non-string elements are
    // coerced by join() and stay inert (`in` is type-strict):
    // the string uid '123' is NOT admitted by a numeric element.
    await assertSucceeds(
      setDoc(sharingStateRef(ownerDb, 'shared1'), {
        scorerUids: Array.from({ length: 10 }, (_, i) => `user-${i}`),
      })
    );
    await assertSucceeds(
      setDoc(sharingStateRef(ownerDb, 'shared1'), { scorerUids: [123] })
    );
    const numericUidDb = testEnv.authenticatedContext('123').firestore();
    await assertFails(getDoc(sharingStateRef(numericUidDb, 'shared1')));
  });

  it('delete: parent owner only', async () => {
    await seedState();
    const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
    await assertFails(deleteDoc(sharingStateRef(scorerDb, 'shared1')));
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(deleteDoc(sharingStateRef(ownerDb, 'shared1')));
  });

  describe('invite join (audit #12 backend)', () => {
    it('happy path: one blind write appends exactly the caller and records the presented token', async () => {
      await seedState({ scorerUids: [SCORER], inviteToken: TOKEN });
      const joinerDb = testEnv.authenticatedContext(OTHER).firestore();
      await assertSucceeds(
        updateDoc(sharingStateRef(joinerDb, 'shared1'), {
          scorerUids: arrayUnion(OTHER),
          joinToken: TOKEN,
        })
      );
      // The joiner is now listed: they may read the state and
      // the (private) match itself.
      await assertSucceeds(getDoc(sharingStateRef(joinerDb, 'shared1')));
      await assertSucceeds(getDoc(doc(joinerDb, 'matches', 'shared1')));
    });

    it('wrong token, missing token, and no-token-on-doc are all denied', async () => {
      await seedState({ scorerUids: [SCORER], inviteToken: TOKEN });
      const joinerDb = testEnv.authenticatedContext(OTHER).firestore();
      await assertFails(
        updateDoc(sharingStateRef(joinerDb, 'shared1'), {
          scorerUids: arrayUnion(OTHER),
          joinToken: 'f'.repeat(40),
        })
      );
      await assertFails(
        updateDoc(sharingStateRef(joinerDb, 'shared1'), {
          scorerUids: arrayUnion(OTHER),
        })
      );
      // No inviteToken stored on the document at all.
      await seedState({ scorerUids: [SCORER] });
      await assertFails(
        updateDoc(sharingStateRef(joinerDb, 'shared1'), {
          scorerUids: arrayUnion(OTHER),
          joinToken: TOKEN,
        })
      );
    });

    it('a join cannot add anyone but the caller, nor more than one member', async () => {
      await seedState({ scorerUids: [SCORER], inviteToken: TOKEN });
      const joinerDb = testEnv.authenticatedContext(OTHER).firestore();
      // arrayUnion of SOMEONE ELSE's uid.
      await assertFails(
        updateDoc(sharingStateRef(joinerDb, 'shared1'), {
          scorerUids: arrayUnion(STRANGER_UID),
          joinToken: TOKEN,
        })
      );
      // A crafted full-state write adding two at once.
      await assertFails(
        setDoc(sharingStateRef(joinerDb, 'shared1'), {
          scorerUids: [SCORER, OTHER, STRANGER_UID],
          inviteToken: TOKEN,
          joinToken: TOKEN,
        })
      );
    });

    it('the 11th member cannot join (list cap)', async () => {
      await seedState({
        scorerUids: Array.from({ length: 10 }, (_, i) => `user-${i}`),
        inviteToken: TOKEN,
      });
      const joinerDb = testEnv.authenticatedContext(OTHER).firestore();
      await assertFails(
        updateDoc(sharingStateRef(joinerDb, 'shared1'), {
          scorerUids: arrayUnion(OTHER),
          joinToken: TOKEN,
        })
      );
    });

    it('a join write may not touch the claim or the invite token', async () => {
      await seedState({ scorerUids: [SCORER], inviteToken: TOKEN });
      const joinerDb = testEnv.authenticatedContext(OTHER).firestore();
      await assertFails(
        updateDoc(sharingStateRef(joinerDb, 'shared1'), {
          scorerUids: arrayUnion(OTHER),
          joinToken: TOKEN,
          activeScorerUid: OTHER,
        })
      );
      await assertFails(
        setDoc(sharingStateRef(joinerDb, 'shared1'), {
          scorerUids: [SCORER, OTHER],
          inviteToken: 'f'.repeat(40),
          joinToken: TOKEN,
        })
      );
    });

    it('an already-listed scorer cannot re-join; a join against a missing state fails', async () => {
      await seedState({ scorerUids: [SCORER], inviteToken: TOKEN });
      const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
      await assertFails(
        updateDoc(sharingStateRef(scorerDb, 'shared1'), {
          scorerUids: arrayUnion(SCORER),
          joinToken: TOKEN,
        })
      );
      await seedMatchOnly('nostate2');
      const joinerDb = testEnv.authenticatedContext(OTHER).firestore();
      await assertFails(
        updateDoc(sharingStateRef(joinerDb, 'nostate2'), {
          scorerUids: arrayUnion(OTHER),
          joinToken: TOKEN,
        })
      );
    });

    it('after a join, the next owner sharing write clears the recorded joinToken', async () => {
      await seedState({ scorerUids: [SCORER], inviteToken: TOKEN });
      const joinerDb = testEnv.authenticatedContext(OTHER).firestore();
      await assertSucceeds(
        updateDoc(sharingStateRef(joinerDb, 'shared1'), {
          scorerUids: arrayUnion(OTHER),
          joinToken: TOKEN,
        })
      );
      const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
      // Owner removes the joiner again with a full-state write
      // that omits joinToken (the client's shape) — admitted,
      // and the proof is gone.
      await assertSucceeds(
        setDoc(sharingStateRef(ownerDb, 'shared1'), {
          scorerUids: [SCORER],
          inviteToken: TOKEN,
        })
      );
      const snap = await getDoc(sharingStateRef(ownerDb, 'shared1'));
      expect(snap.data()?.joinToken).toBeUndefined();
    });
  });
});

describe('matches/{id}/eventChunks/{chunkId} (Wave Y2 chunked event sync)', () => {
  // Wave Y2 (audit #10): the match document is LIGHT; the event
  // log replicates as version-range chunk documents under the
  // match. Reads mirror the parent match's read; writes belong
  // to the owner or the claim-holding listed scorer.
  function validChunk(overrides: Record<string, unknown> = {}) {
    return {
      fromVersion: 1,
      toVersion: 100,
      events: [
        { eventId: 'ev_1', matchId: 'chunkm1', version: 1, type: 'BALL_SCORED', payload: {} },
      ],
      checksum: 'deadbeef',
      updatedAtMs: Date.now(),
      ...overrides,
    };
  }

  function chunkRef(db: any, matchId: string, chunkId = 'v000000') {
    return doc(db, 'matches', matchId, 'eventChunks', chunkId);
  }

  function chunksCol(db: any, matchId: string) {
    return collection(db, 'matches', matchId, 'eventChunks');
  }

  async function seedChunkMatch(
    id: string,
    matchOverrides: Record<string, unknown> = {},
    state?: Record<string, unknown>,
  ) {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'matches', id), validMatch(id, matchOverrides));
      if (state) {
        await setDoc(doc(db, 'matches', id, 'sharing', 'state'), state);
      }
    });
  }

  it('the owner can create, read, list, update and delete chunks', async () => {
    await seedChunkMatch('chunkm1');
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(setDoc(chunkRef(ownerDb, 'chunkm1'), validChunk()));
    await assertSucceeds(getDoc(chunkRef(ownerDb, 'chunkm1')));
    const snap = await assertSucceeds(getDocs(chunksCol(ownerDb, 'chunkm1')));
    expect(snap.size).toBe(1);
    await assertSucceeds(
      setDoc(chunkRef(ownerDb, 'chunkm1'), validChunk({ checksum: 'cafebabe' }))
    );
    await assertSucceeds(deleteDoc(chunkRef(ownerDb, 'chunkm1')));
  });

  it('anyone can read chunks of a PUBLIC match (get and list)', async () => {
    await seedChunkMatch('chunkm2', { isPublic: true });
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(setDoc(chunkRef(ownerDb, 'chunkm2'), validChunk()));

    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(getDoc(chunkRef(anonDb, 'chunkm2')));
    const snap = await assertSucceeds(getDocs(chunksCol(anonDb, 'chunkm2')));
    expect(snap.size).toBe(1);
  });

  it('chunks of a PRIVATE match are denied to strangers and anonymous readers', async () => {
    await seedChunkMatch('chunkm3');
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(setDoc(chunkRef(ownerDb, 'chunkm3'), validChunk()));

    const otherDb = testEnv.authenticatedContext(OTHER).firestore();
    await assertFails(getDoc(chunkRef(otherDb, 'chunkm3')));
    await assertFails(getDocs(chunksCol(otherDb, 'chunkm3')));
    const anonDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(chunkRef(anonDb, 'chunkm3')));
    await assertFails(getDocs(chunksCol(anonDb, 'chunkm3')));
  });

  it('a listed scorer can read chunks of a private shared match', async () => {
    await seedChunkMatch('chunkm4', {}, { scorerUids: [SCORER, SCORER2] });
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(setDoc(chunkRef(ownerDb, 'chunkm4'), validChunk()));

    const scorerDb = testEnv.authenticatedContext(SCORER).firestore();
    await assertSucceeds(getDoc(chunkRef(scorerDb, 'chunkm4')));
    const snap = await assertSucceeds(getDocs(chunksCol(scorerDb, 'chunkm4')));
    expect(snap.size).toBe(1);
  });

  it('the claim-holding scorer can write and delete chunks; a listed scorer without the claim cannot', async () => {
    await seedChunkMatch(
      'chunkm5',
      {},
      { scorerUids: [SCORER, SCORER2], activeScorerUid: SCORER },
    );
    const holderDb = testEnv.authenticatedContext(SCORER).firestore();
    await assertSucceeds(setDoc(chunkRef(holderDb, 'chunkm5'), validChunk()));
    await assertSucceeds(
      setDoc(chunkRef(holderDb, 'chunkm5'), validChunk({ checksum: 'beefcafe' }))
    );

    const nonHolderDb = testEnv.authenticatedContext(SCORER2).firestore();
    await assertFails(setDoc(chunkRef(nonHolderDb, 'chunkm5'), validChunk()));
    await assertFails(
      setDoc(chunkRef(nonHolderDb, 'chunkm5', 'v000100'), validChunk({ fromVersion: 101, toVersion: 200 }))
    );
    await assertFails(deleteDoc(chunkRef(nonHolderDb, 'chunkm5')));

    // The holder may also delete (an undo emptying the range).
    await assertSucceeds(deleteDoc(chunkRef(holderDb, 'chunkm5')));
  });

  it('shape validation: oversized, empty, off-grid and future-dated chunks are denied', async () => {
    await seedChunkMatch('chunkm6');
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    const manyEvents = Array.from({ length: 101 }, (_, i) => ({
      eventId: `ev_${i + 1}`,
      version: i + 1,
      type: 'BALL_SCORED',
      payload: {},
    }));
    // 101 events in one chunk.
    await assertFails(setDoc(chunkRef(ownerDb, 'chunkm6'), validChunk({ events: manyEvents })));
    // An empty chunk (ranges are deleted, never written empty).
    await assertFails(setDoc(chunkRef(ownerDb, 'chunkm6'), validChunk({ events: [] })));
    // Off the 100-version grid.
    await assertFails(
      setDoc(chunkRef(ownerDb, 'chunkm6'), validChunk({ fromVersion: 2, toVersion: 101 }))
    );
    await assertFails(
      setDoc(chunkRef(ownerDb, 'chunkm6'), validChunk({ fromVersion: 1, toVersion: 150 }))
    );
    // Future-dated beyond the +5 min server-clock bound.
    await assertFails(
      setDoc(
        chunkRef(ownerDb, 'chunkm6'),
        validChunk({ updatedAtMs: Date.now() + 60 * 60 * 1000 })
      )
    );
    // Foreign keys are not admitted.
    await assertFails(
      setDoc(chunkRef(ownerDb, 'chunkm6'), validChunk({ events2: [] }))
    );
  });

  it('a chunk range is immutable on update — content moves inside the range only', async () => {
    await seedChunkMatch('chunkm7');
    const ownerDb = testEnv.authenticatedContext(OWNER).firestore();
    await assertSucceeds(setDoc(chunkRef(ownerDb, 'chunkm7'), validChunk()));
    await assertFails(
      updateDoc(chunkRef(ownerDb, 'chunkm7'), { fromVersion: 101, toVersion: 200 })
    );
    await assertSucceeds(
      updateDoc(chunkRef(ownerDb, 'chunkm7'), { checksum: 'beefbeef', updatedAtMs: Date.now() })
    );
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
