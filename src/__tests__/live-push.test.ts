/**
 * Live improvement programme Phase 5 (2026-12-01) — Web Push
 * notifications + follow team; fan-out redesigned by Bug Hunt 5
 * fix wave P (2026-12-03).
 *
 * Pins:
 *  - the pure helpers of LivePushService (topics, support matrix,
 *    sha256 doc id, payload builders, transition detection);
 *  - the encrypted subscription model: addTopics writes ONE
 *    document { topics, enc, updatedAtMs } whose enc round-trips
 *    through the server-side decryptor back to the exact browser
 *    subscription material; legacy documents without enc read as
 *    NOT subscribed (self-heal on the next subscribe);
 *  - the notify trigger: transitions POST one small request per
 *    event topic to /api/push/send (no endpoints, no Firestore
 *    reads of other users), failures roll the claim back
 *    (compare-and-restore, A5-2), the persisted state is re-read
 *    fresh so two tabs announce once (A5-3), an undone +
 *    re-scored wicket is not re-announced (A5-4), and live
 *    matches are never LRU-evicted (A5-6);
 *  - pushSendCore (the /api/push/send brain): strict validation
 *    with the topic bound to the matchId, unconfigured 503,
 *    stale match 422, server-side fan-out over the REST list
 *    (topic filter, decrypt, bounded sends, 410 → document
 *    deleted, counts-only response);
 *  - Wave S (2026-12-05): the notify POST is authenticated
 *    (client attaches the publisher's ID token; the core answers
 *    401 unverified / 403 neither-owner-nor-claim-holder, the
 *    claim read from matches/{id}/sharing/state with the
 *    caller's token), requests use kind+params rendered
 *    server-side per subscription `lang` (EN templates identical
 *    to the old client builders; BN with Bengali digits), the
 *    legacy payload shape still delivers as-is, and subscription
 *    documents stamp `lang` from the saved language preference;
 *  - the firestore.rules push blocks and the sw.js push handlers
 *    (repo file pins, same style as Phase 1).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, generateKeyPairSync } from 'node:crypto';

const fsMock = vi.hoisted(() => ({
  getDoc: vi.fn(),
  setDoc: vi.fn(),
  deleteDoc: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn(() => ({})),
  doc: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments })),
  query: vi.fn(() => ({})),
  where: vi.fn(() => ({})),
  getDocs: vi.fn(),
  getDoc: fsMock.getDoc,
  setDoc: fsMock.setDoc,
  deleteDoc: fsMock.deleteDoc,
}));

/** Wave S #5: the notify POST carries the publisher's ID token.
 * Tests run signed-in by default; the no-auth test clears this. */
const authMock = vi.hoisted(() => ({
  currentUser: { getIdToken: async () => 'test-id-token' } as {
    getIdToken: () => Promise<string>;
  } | null,
}));

vi.mock('../infrastructure/auth/firebase', () => ({
  firestore: { isMock: true },
  checkFirebaseConfigured: vi.fn().mockReturnValue(true),
  auth: authMock,
}));

import * as push from '../infrastructure/live/LivePushService';
import {
  handlePushNotify,
  validatePushNotifyBody,
  parseLiveDocUpdatedAtMs,
  parseLiveDocState,
  parsePushSubscriptionsListPage,
  decryptPushSubscriptionEnc,
  renderPushNotification,
  verifyFirebaseIdToken,
  type PushSendDeps,
} from '../infrastructure/live/pushSendCore';
import type { LiveMatchSnapshot } from '@/domain/live/types';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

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
    matchId: 'm-push-1',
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

/** A snapshot whose latest innings shows `wickets` down, the
 * last of them `player`. */
function wicketSnapshot(matchId: string, wickets: number, player: string): LiveMatchSnapshot {
  return snapshot({
    matchId,
    innings: [innings(wickets, 62, player)],
    current: {
      ...(snapshot().current as object),
      runs: 62,
      wickets,
    } as LiveMatchSnapshot['current'],
  });
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe('topics + support matrix', () => {
  it('builds match and team topics', () => {
    expect(push.matchTopic('m1')).toBe('match:m1');
    expect(push.teamTopic('HUNGRY XI')).toBe('team:HUNGRY XI');
  });

  it('no VAPID key → unconfigured, whatever the platform offers', () => {
    expect(
      push.detectPushSupport({
        hasServiceWorker: true,
        hasPushManager: true,
        hasNotification: true,
        vapidPublicKey: null,
      }),
    ).toBe('unconfigured');
  });

  it('key present but a platform piece missing → unsupported', () => {
    const base = {
      hasServiceWorker: true,
      hasPushManager: true,
      hasNotification: true,
      vapidPublicKey: 'key',
    };
    expect(push.detectPushSupport({ ...base, hasPushManager: false })).toBe('unsupported');
    expect(push.detectPushSupport({ ...base, hasServiceWorker: false })).toBe('unsupported');
    expect(push.detectPushSupport({ ...base, hasNotification: false })).toBe('unsupported');
    expect(push.detectPushSupport(base)).toBe('supported');
  });
});

describe('subscriptionDocId + key decoding', () => {
  it('is the lowercase hex sha256 of the endpoint', async () => {
    // sha256('abc') — the FIPS 180-4 example vector.
    await expect(push.subscriptionDocId('abc')).resolves.toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    const endpoint = 'https://fcm.googleapis.com/fcm/send/xyz';
    await expect(push.subscriptionDocId(endpoint)).resolves.toBe(
      createHash('sha256').update(endpoint).digest('hex'),
    );
  });

  it('decodes base64url VAPID keys', () => {
    const bytes = push.urlBase64ToUint8Array('BAABAA');
    expect([...bytes]).toEqual([4, 0, 1, 0]);
  });
});

describe('parseFollowedTeams', () => {
  it('parses, dedupes and rejects junk', () => {
    expect(push.parseFollowedTeams(null)).toEqual([]);
    expect(push.parseFollowedTeams('not json')).toEqual([]);
    expect(push.parseFollowedTeams('{"a":1}')).toEqual([]);
    expect(push.parseFollowedTeams('["A","B","A",42,""]')).toEqual(['A', 'B']);
  });
});

// ---------------------------------------------------------------------------
// Transition detection + payloads
// ---------------------------------------------------------------------------

describe('detectNotifyEvents', () => {
  it('first publish of a live match → start to BOTH team topics', () => {
    const events = push.detectNotifyEvents(null, snapshot());
    expect(events).toHaveLength(1);
    expect(events[0].kind).toBe('start');
    expect(events[0].topics).toEqual(['team:SULTANPUR', 'team:HUNGRY XI']);
    expect(events[0].payload.title).toBe('🔴 LIVE: SULTANPUR vs HUNGRY XI');
    expect(events[0].payload.body).toContain('NARSINGDI TOPY');
    expect(events[0].payload.url).toBe('/live/m-push-1');
  });

  it('Bug Hunt 4 A-F8: first publish already completed → the result event', () => {
    const events = push.detectNotifyEvents(
      null,
      snapshot({ status: 'completed', resultText: 'SULTANPUR won' }),
    );
    expect(events).toHaveLength(1);
    expect(events[0].kind).toBe('result');
    expect(events[0].topics).toEqual(['match:m-push-1']);
    expect(events[0].payload.body).toBe('SULTANPUR won');
  });

  it('an ordinary ball → nothing', () => {
    const prev = snapshot();
    const next = snapshot({ statusLine: 'SULTANPUR 63/1 (3.5 ov)' });
    expect(push.detectNotifyEvents(prev, next)).toEqual([]);
  });

  it('wickets increase → wicket event with the dismissal in the body', () => {
    const prev = snapshot();
    const next = wicketSnapshot('m-push-1', 2, 'SAKIB');
    const events = push.detectNotifyEvents(prev, next);
    expect(events).toHaveLength(1);
    expect(events[0].kind).toBe('wicket');
    expect(events[0].topics).toEqual(['match:m-push-1']);
    expect(events[0].payload.title).toBe('WICKET');
    expect(events[0].payload.body).toBe('SULTANPUR 62/2 — SAKIB — c SHAKIB b HIMO');
  });

  it('completion → result only, even when the last ball took a wicket', () => {
    const prev = snapshot();
    const next = snapshot({
      status: 'completed',
      innings: [innings(2, 62)],
      resultText: 'HUNGRY XI won by 3 wickets',
    });
    const events = push.detectNotifyEvents(prev, next);
    expect(events.map((e) => e.kind)).toEqual(['result']);
    expect(events[0].payload.body).toBe('HUNGRY XI won by 3 wickets');
  });

  it('already completed → nothing more', () => {
    const done = snapshot({ status: 'completed', resultText: 'x' });
    expect(push.detectNotifyEvents(done, done)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Encryption round-trip (client encrypt → server decrypt)
// ---------------------------------------------------------------------------

const wrapKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const WRAP_PUBLIC_B64 = wrapKeys.publicKey
  .export({ type: 'spki', format: 'der' })
  .toString('base64');
const WRAP_PRIVATE_B64 = wrapKeys.privateKey
  .export({ type: 'pkcs8', format: 'der' })
  .toString('base64');

const MATERIAL = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/xyz',
  p256dh: `B${'A'.repeat(86)}`,
  auth: 'a'.repeat(22),
};

describe('subscription material encryption (Bug Hunt 5 fix wave P)', () => {
  it('round-trips: the server decryptor recovers the exact material', async () => {
    const enc = await push.encryptPushSubscriptionMaterial(MATERIAL, WRAP_PUBLIC_B64);
    expect(typeof enc).toBe('string');
    // The stored ciphertext must not leak the material in the clear.
    expect(enc).not.toContain(MATERIAL.endpoint);
    expect(enc).not.toContain(MATERIAL.p256dh);
    expect(decryptPushSubscriptionEnc(enc, WRAP_PRIVATE_B64)).toEqual({
      endpoint: MATERIAL.endpoint,
      keys: { p256dh: MATERIAL.p256dh, auth: MATERIAL.auth },
    });
  });

  it('a wrong key, a tampered envelope and garbage all decrypt to null', async () => {
    const enc = await push.encryptPushSubscriptionMaterial(MATERIAL, WRAP_PUBLIC_B64);
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const otherPrivate = other.privateKey
      .export({ type: 'pkcs8', format: 'der' })
      .toString('base64');
    expect(decryptPushSubscriptionEnc(enc, otherPrivate)).toBeNull();

    const parsed = JSON.parse(enc) as { k: string; iv: string; ct: string };
    const tampered = JSON.stringify({
      ...parsed,
      ct: `${parsed.ct.slice(0, -4)}AAAA`,
    });
    expect(decryptPushSubscriptionEnc(tampered, WRAP_PRIVATE_B64)).toBeNull();
    expect(decryptPushSubscriptionEnc('not json', WRAP_PRIVATE_B64)).toBeNull();
    expect(decryptPushSubscriptionEnc('{}', WRAP_PRIVATE_B64)).toBeNull();
    expect(decryptPushSubscriptionEnc('', WRAP_PRIVATE_B64)).toBeNull();
  });

  it('each encryption uses fresh randomness (no deterministic ciphertext)', async () => {
    const a = await push.encryptPushSubscriptionMaterial(MATERIAL, WRAP_PUBLIC_B64);
    const b = await push.encryptPushSubscriptionMaterial(MATERIAL, WRAP_PUBLIC_B64);
    expect(a).not.toBe(b);
  });
});

// ---------------------------------------------------------------------------
// Notify trigger (scorer side) — one POST per event topic
// ---------------------------------------------------------------------------

describe('notifyPublishedSnapshot — server-side fan-out trigger', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    push.resetLivePushNotifyState();
    authMock.currentUser = { getIdToken: async () => 'test-id-token' };
    fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ sent: 0, gone: 0, skipped: 0 }),
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function postedBodies(): Record<string, unknown>[] {
    return fetchMock.mock.calls.map(
      (c) => JSON.parse((c[1] as { body: string }).body) as Record<string, unknown>,
    );
  }

  it('start: ONE POST per team topic, carrying no subscription material', async () => {
    await push.notifyPublishedSnapshot('m-fan-1', snapshot({ matchId: 'm-fan-1' }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const bodies = postedBodies();
    expect(bodies.map((b) => b.topic).sort()).toEqual(['team:HUNGRY XI', 'team:SULTANPUR']);
    for (const body of bodies) {
      expect(body.matchId).toBe('m-fan-1');
      // Wave S #15: kind+params — the server renders the text.
      expect(Object.keys(body).sort()).toEqual(['kind', 'matchId', 'params', 'topic']);
      expect(body.kind).toBe('start');
      const params = body.params as Record<string, unknown>;
      expect(params.teamA).toBe('SULTANPUR');
      expect(params.teamB).toBe('HUNGRY XI');
      expect(params.tournamentName).toBe('NARSINGDI TOPY');
    }
    expect(fetchMock.mock.calls[0][0]).toBe('/api/push/send');
    // Wave S #5: every POST carries the publisher's ID token.
    for (const call of fetchMock.mock.calls) {
      const headers = (call[1] as { headers: Record<string, string> }).headers;
      expect(headers.Authorization).toBe('Bearer test-id-token');
    }
  });

  it('Wave S #5: with no signed-in user the send is skipped, never unauthenticated', async () => {
    authMock.currentUser = null;
    const snap = snapshot({ matchId: 'm-fan-noauth' });
    await push.notifyPublishedSnapshot('m-fan-noauth', snap);
    expect(fetchMock).not.toHaveBeenCalled();
    // The transition stays unconsumed: once signed in, the same
    // publish announces (the start event fires then).
    authMock.currentUser = { getIdToken: async () => 'test-id-token' };
    await push.notifyPublishedSnapshot('m-fan-noauth', snap);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('wicket: fires on the increase, not again on the next ordinary publish', async () => {
    await push.notifyPublishedSnapshot('m-fan-2', snapshot({ matchId: 'm-fan-2' }));
    fetchMock.mockClear();
    await push.notifyPublishedSnapshot('m-fan-2', wicketSnapshot('m-fan-2', 2, 'SAKIB'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(postedBodies()[0].topic).toBe('match:m-fan-2');
    // Wave S #15: the wicket goes out as kind+params.
    expect(postedBodies()[0].kind).toBe('wicket');
    const wicketParams = postedBodies()[0].params as Record<string, unknown>;
    expect(wicketParams.battingTeam).toBe('SULTANPUR');
    expect(wicketParams.dismissal).toContain('SAKIB');
    fetchMock.mockClear();
    await push.notifyPublishedSnapshot(
      'm-fan-2',
      snapshot({
        matchId: 'm-fan-2',
        innings: [innings(2, 70)],
        current: { ...(snapshot().current as object), runs: 70, wickets: 2 } as never,
      }),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a failed POST does not consume the transition (A-F7, new shape)', async () => {
    await push.notifyPublishedSnapshot('m-fan-8', snapshot({ matchId: 'm-fan-8' }));
    fetchMock.mockClear();
    fetchMock.mockRejectedValueOnce(new Error('network down'));
    const wicketSnap = wicketSnapshot('m-fan-8', 2, 'SAKIB');
    await push.notifyPublishedSnapshot('m-fan-8', wicketSnap);
    expect(fetchMock).toHaveBeenCalledTimes(1); // attempted, failed
    // The next publish re-attempts the same wicket event.
    await push.notifyPublishedSnapshot('m-fan-8', wicketSnap);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(postedBodies()[1].kind).toBe('wicket');
  });

  it('a non-OK POST response also leaves the transition unconsumed', async () => {
    await push.notifyPublishedSnapshot('m-fan-9', snapshot({ matchId: 'm-fan-9' }));
    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 503,
      json: async () => ({ error: 'push-not-configured' }),
    });
    const wicketSnap = wicketSnapshot('m-fan-9', 2, 'SAKIB');
    await push.notifyPublishedSnapshot('m-fan-9', wicketSnap);
    await push.notifyPublishedSnapshot('m-fan-9', wicketSnap);
    expect(fetchMock).toHaveBeenCalledTimes(2); // retried once, then announced
    await push.notifyPublishedSnapshot('m-fan-9', wicketSnap);
    expect(fetchMock).toHaveBeenCalledTimes(2); // and not a third time
  });

  it('Bug Hunt 4 A-F8: a cold-start completed publish fans out the result exactly once', async () => {
    const done = snapshot({
      matchId: 'm-fan-5',
      status: 'completed',
      resultText: 'HUNGRY XI won by 3 wickets',
    });
    await push.notifyPublishedSnapshot('m-fan-5', done);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(postedBodies()[0].topic).toBe('match:m-fan-5');
    expect(postedBodies()[0].kind).toBe('result');
    expect((postedBodies()[0].params as Record<string, unknown>).resultText).toBe(
      'HUNGRY XI won by 3 wickets',
    );
    await push.notifyPublishedSnapshot('m-fan-5', done);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('Bug Hunt 5 A5-2: a slow failing notify cannot roll back a newer advance', async () => {
    await push.notifyPublishedSnapshot('m-a52', snapshot({ matchId: 'm-a52' }));
    expect(fetchMock).toHaveBeenCalledTimes(2); // start

    // Wicket 2's notify hangs on its POST…
    let rejectFetch: (error: Error) => void = () => undefined;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFetch = reject;
        }),
    );
    const first = push.notifyPublishedSnapshot('m-a52', wicketSnapshot('m-a52', 2, 'SAKIB'));

    // …while wicket 3's notify succeeds and advances the state.
    await push.notifyPublishedSnapshot('m-a52', wicketSnapshot('m-a52', 3, 'HIMO'));
    expect(fetchMock).toHaveBeenCalledTimes(4); // start ×2 + wicket2 attempt + wicket3

    // The first notify's POST now fails. The Bug Hunt 4 rollback
    // restored the pre-claim snapshot unconditionally, wiping
    // wicket 3's advance — the next publish then re-sent wicket
    // 3. Compare-and-restore must leave the newer state alone.
    rejectFetch(new Error('network down'));
    await first;
    fetchMock.mockClear();
    await push.notifyPublishedSnapshot('m-a52', wicketSnapshot('m-a52', 3, 'HIMO'));
    expect(fetchMock).not.toHaveBeenCalled(); // no duplicate wicket 3
  });

  it('Bug Hunt 5 A5-4: undo + re-score of the SAME wicket does not re-announce it', async () => {
    const id = 'm-a54';
    await push.notifyPublishedSnapshot(id, snapshot({ matchId: id })); // start
    fetchMock.mockClear();

    await push.notifyPublishedSnapshot(id, wicketSnapshot(id, 2, 'SAKIB'));
    expect(fetchMock).toHaveBeenCalledTimes(1); // wicket 2 (SAKIB) announced
    fetchMock.mockClear();

    // Undo (back to 1 wicket), then re-score the same dismissal:
    // the wickets-increase diff fires detection, but the identity
    // was already announced — no second push.
    await push.notifyPublishedSnapshot(id, snapshot({ matchId: id }));
    await push.notifyPublishedSnapshot(id, wicketSnapshot(id, 2, 'SAKIB'));
    expect(fetchMock).not.toHaveBeenCalled();

    // Undo again, then a DIFFERENT batter falls as wicket 2:
    // different identity — it announces.
    await push.notifyPublishedSnapshot(id, snapshot({ matchId: id }));
    await push.notifyPublishedSnapshot(id, wicketSnapshot(id, 2, 'HIMO'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Shared-storage describes (reloads / tabs) — one Map-backed
// localStorage shared by every "page load": a reload or second
// tab is a fresh module registry over the SAME storage.
// ---------------------------------------------------------------------------

describe('notified state across reloads and tabs', () => {
  const store = new Map<string, string>();
  let fetchMock: ReturnType<typeof vi.fn>;

  function installStorage() {
    const shim = {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => {
        store.set(k, String(v));
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() {
        return store.size;
      },
    };
    vi.stubGlobal('window', { localStorage: shim });
    vi.stubGlobal('localStorage', shim);
  }

  async function freshService() {
    vi.resetModules();
    installStorage();
    return import('../infrastructure/live/LivePushService');
  }

  beforeEach(() => {
    store.clear();
    fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ sent: 0, gone: 0, skipped: 0 }),
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Bug Hunt 4 A-F1: no second start after a reload; wicket and result dedupe survive too', async () => {
    const svc1 = await freshService();
    await svc1.notifyPublishedSnapshot('m-push-1', snapshot());
    expect(fetchMock).toHaveBeenCalledTimes(2); // start → 2 topic POSTs

    const svc2 = await freshService(); // simulated reload
    await svc2.notifyPublishedSnapshot('m-push-1', snapshot());
    expect(fetchMock).toHaveBeenCalledTimes(2); // NO second start

    const wicketSnap = wicketSnapshot('m-push-1', 2, 'SAKIB');
    await svc2.notifyPublishedSnapshot('m-push-1', wicketSnap);
    expect(fetchMock).toHaveBeenCalledTimes(3); // the wicket still fires

    const svc3 = await freshService(); // another reload
    await svc3.notifyPublishedSnapshot('m-push-1', wicketSnap);
    expect(fetchMock).toHaveBeenCalledTimes(3); // wicket dedupe survived

    const done = snapshot({ status: 'completed', resultText: 'HUNGRY XI won by 3 wickets' });
    await svc3.notifyPublishedSnapshot('m-push-1', done);
    expect(fetchMock).toHaveBeenCalledTimes(4); // result fires once
    await svc3.notifyPublishedSnapshot('m-push-1', done);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('a genuinely new match still fires start after a reload; unpublish clears the record', async () => {
    const svc1 = await freshService();
    await svc1.notifyPublishedSnapshot('m-push-1', snapshot());
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const svc2 = await freshService();
    await svc2.notifyPublishedSnapshot('m-other', snapshot({ matchId: 'm-other' }));
    expect(fetchMock).toHaveBeenCalledTimes(4); // new match → start fires

    svc2.resetLivePushNotifyState('m-other');
    await svc2.notifyPublishedSnapshot('m-other', snapshot({ matchId: 'm-other' }));
    expect(fetchMock).toHaveBeenCalledTimes(6); // announces again after reset
  });

  it('Bug Hunt 5 A5-3: two tabs sharing one localStorage announce each transition once', async () => {
    const tabA = await freshService();
    await tabA.notifyPublishedSnapshot('m-a53', snapshot({ matchId: 'm-a53' }));
    expect(fetchMock).toHaveBeenCalledTimes(2); // start

    // A second tab (fresh module, same storage) re-publishing the
    // same snapshot must not re-announce: it re-reads the
    // persisted state fresh instead of trusting a per-tab cache.
    const tabB = await freshService();
    await tabB.notifyPublishedSnapshot('m-a53', snapshot({ matchId: 'm-a53' }));
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Tab B scores a wicket — announced once…
    const wicketSnap = wicketSnapshot('m-a53', 2, 'SAKIB');
    await tabB.notifyPublishedSnapshot('m-a53', wicketSnap);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // …and tab A, whose in-memory prev is stale, does not repeat
    // it: the further-advanced persisted state wins the diff.
    await tabA.notifyPublishedSnapshot('m-a53', wicketSnap);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('Bug Hunt 5 A5-6: a live match is never evicted — 51 live matches, no re-announced start', async () => {
    const svc = await freshService();
    for (let i = 1; i <= 51; i += 1) {
      await svc.notifyPublishedSnapshot(`m-live-${i}`, snapshot({ matchId: `m-live-${i}` }));
    }
    expect(fetchMock).toHaveBeenCalledTimes(102); // 51 starts × 2 topics

    // The pre-fix 50-entry LRU evicted m-live-1 (the oldest), so
    // a reload re-announced its start. Live entries are now
    // eviction-proof; the store exceeds the cap instead.
    const svc2 = await freshService();
    await svc2.notifyPublishedSnapshot('m-live-1', snapshot({ matchId: 'm-live-1' }));
    expect(fetchMock).toHaveBeenCalledTimes(102);
  });

  it('Bug Hunt 5 A5-6: stale entries from a previous session are still evicted past the cap', async () => {
    const svc = await freshService();
    for (let i = 1; i <= 51; i += 1) {
      await svc.notifyPublishedSnapshot(`m-old-${i}`, snapshot({ matchId: `m-old-${i}` }));
    }
    fetchMock.mockClear();

    // New session: none of the old matches is live HERE, so the
    // next advance evicts the two oldest stale entries to return
    // the store to the cap.
    const svc2 = await freshService();
    await svc2.notifyPublishedSnapshot('m-new', snapshot({ matchId: 'm-new' }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fetchMock.mockClear();

    await svc2.notifyPublishedSnapshot('m-old-3', snapshot({ matchId: 'm-old-3' }));
    expect(fetchMock).not.toHaveBeenCalled(); // survived eviction
    await svc2.notifyPublishedSnapshot('m-old-1', snapshot({ matchId: 'm-old-1' }));
    expect(fetchMock).toHaveBeenCalledTimes(2); // evicted → start re-announces
  });
});

// ---------------------------------------------------------------------------
// addTopics / getOwnTopics / removeTopics — the encrypted write
// ---------------------------------------------------------------------------

describe('subscription document writes', () => {
  const ENDPOINT = 'https://push.example/sub-1';
  const P256DH = `B${'A'.repeat(86)}`;
  const AUTH = 'a'.repeat(22);

  beforeEach(() => {
    fsMock.getDoc.mockReset();
    fsMock.setDoc.mockReset().mockResolvedValue(undefined);
    fsMock.deleteDoc.mockReset().mockResolvedValue(undefined);
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = P256DH;
    process.env.NEXT_PUBLIC_PUSH_WRAP_PUBLIC_KEY = WRAP_PUBLIC_B64;
    const browserSub = {
      endpoint: ENDPOINT,
      toJSON: () => ({ endpoint: ENDPOINT, keys: { p256dh: P256DH, auth: AUTH } }),
      unsubscribe: vi.fn().mockResolvedValue(true),
    };
    const registration = {
      pushManager: {
        getSubscription: vi.fn().mockResolvedValue(browserSub),
        subscribe: vi.fn(),
      },
    };
    const notification = {
      permission: 'granted' as NotificationPermission,
      requestPermission: vi.fn().mockResolvedValue('granted' as NotificationPermission),
    };
    vi.stubGlobal('window', { PushManager: class {}, Notification: notification });
    vi.stubGlobal('Notification', notification);
    vi.stubGlobal('navigator', {
      serviceWorker: {
        getRegistration: vi.fn().mockResolvedValue(registration),
        ready: Promise.resolve(registration),
      },
    });
  });

  afterEach(() => {
    delete process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    delete process.env.NEXT_PUBLIC_PUSH_WRAP_PUBLIC_KEY;
    vi.unstubAllGlobals();
  });

  it('addTopics writes ONE document { topics, enc, updatedAtMs, lang } under the sha256 id', async () => {
    fsMock.getDoc.mockResolvedValue({ exists: () => false });
    await expect(push.addTopics(['match:m-add-1'])).resolves.toBe('ok');
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);
    const [ref, record] = fsMock.setDoc.mock.calls[0];
    const expectedId = createHash('sha256').update(ENDPOINT).digest('hex');
    expect(ref).toEqual({ path: ['push_subscriptions', expectedId] });
    // Wave S #15: the document also carries the recipient
    // language (default 'en' — no saved preference in this env).
    expect(Object.keys(record).sort()).toEqual(['enc', 'lang', 'topics', 'updatedAtMs']);
    expect(record.lang).toBe('en');
    expect(record.topics).toEqual(['match:m-add-1']);
    expect(typeof record.updatedAtMs).toBe('number');
    // The stored enc decrypts (server-side) to the exact browser
    // subscription material — and contains none of it in clear.
    expect(record.enc).not.toContain(ENDPOINT);
    expect(decryptPushSubscriptionEnc(record.enc, WRAP_PRIVATE_B64)).toEqual({
      endpoint: ENDPOINT,
      keys: { p256dh: P256DH, auth: AUTH },
    });
  });

  it('Wave S #15: addTopics stamps lang from the saved language preference', async () => {
    // Re-stub window with a localStorage carrying the Bengali
    // preference (LanguageContext's `preferred_language` key).
    const notification = {
      permission: 'granted' as NotificationPermission,
      requestPermission: vi.fn().mockResolvedValue('granted' as NotificationPermission),
    };
    vi.stubGlobal('window', {
      PushManager: class {},
      Notification: notification,
      localStorage: {
        getItem: (k: string) => (k === 'preferred_language' ? 'bn' : null),
        setItem: () => undefined,
        removeItem: () => undefined,
      },
    });
    expect(push.currentPushLang()).toBe('bn');
    fsMock.getDoc.mockResolvedValue({ exists: () => false });
    await expect(push.addTopics(['match:m-add-bn'])).resolves.toBe('ok');
    const record = fsMock.setDoc.mock.calls[0][1];
    expect(record.lang).toBe('bn');
  });

  it('addTopics merges with existing topics, new ones first (healing a legacy doc)', async () => {
    fsMock.getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({ topics: ['team:OLD'], updatedAtMs: 1 }), // legacy split shape, no enc
    });
    await expect(push.addTopics(['match:m-add-2'])).resolves.toBe('ok');
    const record = fsMock.setDoc.mock.calls[0][1];
    expect(record.topics).toEqual(['match:m-add-2', 'team:OLD']);
    expect(typeof record.enc).toBe('string');
  });

  it('without the wrap public key, push reports unconfigured and addTopics is unavailable', async () => {
    delete process.env.NEXT_PUBLIC_PUSH_WRAP_PUBLIC_KEY;
    expect(push.currentPushSupport()).toBe('unconfigured');
    await expect(push.addTopics(['match:m-add-3'])).resolves.toBe('unavailable');
    expect(fsMock.setDoc).not.toHaveBeenCalled();
  });

  it('with both keys configured, support is fully supported', () => {
    expect(push.currentPushSupport()).toBe('supported');
  });

  it('getOwnTopics returns the topics when the document carries enc', async () => {
    fsMock.getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({ topics: ['match:m-add-1'], enc: 'ciphertext', updatedAtMs: 1 }),
    });
    await expect(push.getOwnTopics()).resolves.toEqual(['match:m-add-1']);
  });

  it('getOwnTopics treats a legacy document without enc as NOT subscribed', async () => {
    // A split-model document (topics readable, endpoint material
    // in the retired push_endpoints collection) cannot be reached
    // by the server-side fan-out. Reporting [] makes the bell
    // invite a fresh subscribe, which rewrites the document in
    // the encrypted shape (self-heal).
    fsMock.getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({ topics: ['match:m-add-1'], updatedAtMs: 1 }),
    });
    await expect(push.getOwnTopics()).resolves.toEqual([]);
  });

  it('removeTopics down to a remainder rewrites the one document with a fresh enc', async () => {
    fsMock.getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({ topics: ['match:m-add-1', 'team:X'], enc: 'old-ciphertext', updatedAtMs: 1 }),
    });
    await push.removeTopics(['team:X']);
    expect(fsMock.setDoc).toHaveBeenCalledTimes(1);
    const record = fsMock.setDoc.mock.calls[0][1];
    expect(record.topics).toEqual(['match:m-add-1']);
    expect(decryptPushSubscriptionEnc(record.enc, WRAP_PRIVATE_B64)).toEqual({
      endpoint: ENDPOINT,
      keys: { p256dh: P256DH, auth: AUTH },
    });
    expect(fsMock.deleteDoc).not.toHaveBeenCalled();
  });

  it('removeTopics down to empty deletes the one document (no endpoints doc any more)', async () => {
    fsMock.getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({ topics: ['match:m-add-1'], enc: 'ciphertext', updatedAtMs: 1 }),
    });
    await push.removeTopics(['match:m-add-1']);
    expect(fsMock.deleteDoc).toHaveBeenCalledTimes(1);
    expect(fsMock.deleteDoc.mock.calls[0][0]).toEqual({
      path: ['push_subscriptions', createHash('sha256').update(ENDPOINT).digest('hex')],
    });
    expect(fsMock.setDoc).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// setTeamFollowed — the effective-list contract (Bug Hunt 5 C5-6)
// ---------------------------------------------------------------------------

describe('Bug Hunt 5 C5-6 — setTeamFollowed returns the effective list', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('resolves with the applied list even when localStorage writes throw', async () => {
    const throwingStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => undefined,
    };
    vi.stubGlobal('window', { localStorage: throwingStorage });
    // The pre-fix service swallowed the write failure AND left
    // reads returning the stale stored list, so the UI lit the
    // Follow button for a follow that vanished on reload with no
    // signal. The mirror keeps the session consistent and the
    // resolved list is the one actually in force.
    await expect(push.setTeamFollowed('TEAM X', true)).resolves.toEqual(['TEAM X']);
    expect(push.readFollowedTeams()).toEqual(['TEAM X']);
    await expect(push.setTeamFollowed('TEAM X', false)).resolves.toEqual([]);
    expect(push.readFollowedTeams()).toEqual([]);
  });

  it('with working storage, returns and persists the updated list', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
        setItem: (k: string, v: string) => {
          store.set(k, String(v));
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });
    await expect(push.setTeamFollowed('TEAM A', true)).resolves.toEqual(['TEAM A']);
    await expect(push.setTeamFollowed('TEAM B', true)).resolves.toEqual(['TEAM A', 'TEAM B']);
    expect(push.readFollowedTeams()).toEqual(['TEAM A', 'TEAM B']);
    await expect(push.setTeamFollowed('TEAM A', false)).resolves.toEqual(['TEAM B']);
  });
});

// ---------------------------------------------------------------------------
// pushSendCore — the /api/push/send brain (server-side fan-out)
// ---------------------------------------------------------------------------

const NOW = 1_800_000_000_000;
const P256DH = `B${'A'.repeat(86)}`;
const AUTH = 'a'.repeat(22);

function notifyBody(overrides: Record<string, unknown> = {}) {
  return {
    matchId: 'm-push-1',
    topic: 'match:m-push-1',
    payload: { title: 'WICKET', body: 'SULTANPUR 62/2', tag: 'live-wicket-m-push-1' },
    ...overrides,
  };
}

function restDoc(updatedAtMs: number, ownerUid = 'uid-owner') {
  return {
    fields: {
      updatedAtMs: { integerValue: String(updatedAtMs) },
      ownerUid: { stringValue: ownerUid },
    },
  };
}

function restSubDoc(id: string, topics: string[], enc: string, lang?: string) {
  return {
    name: `projects/proj/databases/(default)/documents/push_subscriptions/${id}`,
    fields: {
      topics: { arrayValue: { values: topics.map((t) => ({ stringValue: t })) } },
      enc: { stringValue: enc },
      updatedAtMs: { integerValue: '1' },
      ...(lang ? { lang: { stringValue: lang } } : {}),
    },
  };
}

/** Wave S #5 test verifier: three known tokens, everything else
 * fails verification. 'tok-owner' owns the fixture live doc;
 * 'tok-scorer' is a co-scorer; 'tok-stranger' is signed-in but
 * has no relation to the match. */
const TEST_TOKEN_UIDS: Record<string, string> = {
  'tok-owner': 'uid-owner',
  'tok-scorer': 'uid-scorer',
  'tok-stranger': 'uid-stranger',
};

async function testVerifyIdToken(token: string): Promise<string | null> {
  return TEST_TOKEN_UIDS[token] ?? null;
}

/** Test decryptor: `enc:<name>` decrypts to a subscription on
 * push.example/<name>; anything else is malformed. */
function testDecryptor(enc: string) {
  if (!enc.startsWith('enc:')) return null;
  return {
    endpoint: `https://push.example/${enc.slice('enc:'.length)}`,
    keys: { p256dh: P256DH, auth: AUTH },
  };
}

function makeNotifyDeps(overrides: Partial<PushSendDeps> = {}): PushSendDeps {
  return {
    vapid: { subject: 'mailto:test@example.com', publicKey: 'pub', privateKey: 'priv' },
    wrapPrivateKey: WRAP_PRIVATE_B64,
    firebase: { apiKey: 'api-key', projectId: 'proj' },
    // Wave S #5: authenticated as the live doc's owner by default.
    idToken: 'tok-owner',
    verifyIdToken: testVerifyIdToken,
    fetcher: vi.fn(async (url: string) => {
      if (url.includes('/live_matches/')) {
        return { ok: true, json: async () => restDoc(NOW) };
      }
      if (url.includes('/push_subscriptions')) {
        return { ok: true, json: async () => ({ documents: [] }) };
      }
      return { ok: false, json: async () => ({}) };
    }),
    sender: vi.fn(async () => undefined),
    decryptor: testDecryptor,
    now: NOW,
    ...overrides,
  };
}

function listFetcher(docs: ReturnType<typeof restSubDoc>[]) {
  return vi.fn(async (url: string, init?: { method?: string }) => {
    if (init?.method === 'DELETE') return { ok: true, json: async () => ({}) };
    if (url.includes('/live_matches/')) return { ok: true, json: async () => restDoc(NOW) };
    if (url.includes('/push_subscriptions')) {
      return { ok: true, json: async () => ({ documents: docs }) };
    }
    return { ok: false, json: async () => ({}) };
  });
}

describe('validatePushNotifyBody', () => {
  it('accepts the honest shapes (match topic and team topic)', () => {
    expect(validatePushNotifyBody(notifyBody()).ok).toBe(true);
    expect(validatePushNotifyBody(notifyBody({ topic: 'team:HUNGRY XI' })).ok).toBe(true);
  });

  it('binds the match topic to the envelope matchId (A5-7)', () => {
    expect(validatePushNotifyBody(notifyBody({ topic: 'match:someone-else' }))).toEqual({
      ok: false,
      error: 'bad-topic',
    });
    expect(validatePushNotifyBody(notifyBody({ topic: 'bogus:thing' }))).toEqual({
      ok: false,
      error: 'bad-topic',
    });
    expect(validatePushNotifyBody(notifyBody({ topic: `team:${'x'.repeat(91)}` }))).toEqual({
      ok: false,
      error: 'bad-topic',
    });
  });

  it('rejects bad ids, oversized payload fields and legacy request shapes', () => {
    expect(validatePushNotifyBody(notifyBody({ matchId: 'a/b' }))).toEqual({
      ok: false,
      error: 'bad-match-id',
    });
    expect(
      validatePushNotifyBody(
        notifyBody({ payload: { title: 'x'.repeat(81), body: 'b', tag: 't' } }),
      ),
    ).toEqual({ ok: false, error: 'bad-title' });
    // The pre-redesign shapes (client-supplied subscriptions,
    // single or batched) are not notify requests at all.
    expect(
      validatePushNotifyBody({
        subscription: { endpoint: 'https://x.example', keys: { p256dh: P256DH, auth: AUTH } },
        payload: { title: 't', body: 'b', url: '/live/m-push-1', tag: 'x' },
        matchId: 'm-push-1',
      }).ok,
    ).toBe(false);
    expect(
      validatePushNotifyBody({ requests: [{}], matchId: 'm-push-1' }).ok,
    ).toBe(false);
  });
});

describe('parseLiveDocUpdatedAtMs', () => {
  it('reads integer and double forms, rejects junk', () => {
    expect(parseLiveDocUpdatedAtMs(restDoc(123))).toBe(123);
    expect(parseLiveDocUpdatedAtMs({ fields: { updatedAtMs: { doubleValue: 45.5 } } })).toBe(45.5);
    expect(parseLiveDocUpdatedAtMs({ fields: {} })).toBeNull();
    expect(parseLiveDocUpdatedAtMs(null)).toBeNull();
    expect(parseLiveDocUpdatedAtMs({ fields: { updatedAtMs: { integerValue: '0' } } })).toBeNull();
  });
});

describe('parsePushSubscriptionsListPage', () => {
  it('extracts id, topics and enc; junk documents are skipped', () => {
    const page = parsePushSubscriptionsListPage({
      documents: [
        restSubDoc('abc', ['match:m1'], 'enc:abc'),
        { name: 'projects/p/databases/(default)/documents/push_subscriptions/no-fields' },
        { fields: {} },
      ],
      nextPageToken: 'tok',
    });
    // Wave S #15: parsed docs carry lang ('en' when absent).
    expect(page.docs).toEqual([{ id: 'abc', topics: ['match:m1'], enc: 'enc:abc', lang: 'en' }]);
    expect(page.nextPageToken).toBe('tok');
    expect(parsePushSubscriptionsListPage(null)).toEqual({ docs: [], nextPageToken: null });
  });
});

describe('handlePushNotify', () => {
  it('fans out server-side: only topic subscribers are sent, counts only in the response', async () => {
    const deps = makeNotifyDeps({
      fetcher: listFetcher([
        restSubDoc('s1', ['match:m-push-1'], 'enc:s1'),
        restSubDoc('s2', ['team:OTHER'], 'enc:s2'),
        restSubDoc('s3', ['match:m-push-1', 'team:SULTANPUR'], 'enc:s3'),
      ]),
    });
    const result = await handlePushNotify(notifyBody(), deps);
    expect(result).toEqual({ status: 200, body: { sent: 2, gone: 0, skipped: 0 } });
    const sender = deps.sender as ReturnType<typeof vi.fn>;
    expect(sender).toHaveBeenCalledTimes(2);
    const endpoints = sender.mock.calls.map((c) => c[0].endpoint).sort();
    expect(endpoints).toEqual(['https://push.example/s1', 'https://push.example/s3']);
    // The delivered payload's URL is built server-side from the
    // matchId — the request carried no URL at all.
    const payload = JSON.parse(sender.mock.calls[0][1] as string);
    expect(payload).toEqual({
      title: 'WICKET',
      body: 'SULTANPUR 62/2',
      tag: 'live-wicket-m-push-1',
      url: '/live/m-push-1',
    });
  });

  it('a team-topic event reaches that team’s followers', async () => {
    const deps = makeNotifyDeps({
      fetcher: listFetcher([
        restSubDoc('s1', ['team:SULTANPUR'], 'enc:s1'),
        restSubDoc('s2', ['match:m-push-1'], 'enc:s2'),
      ]),
    });
    const result = await handlePushNotify(notifyBody({ topic: 'team:SULTANPUR' }), deps);
    expect(result.body).toEqual({ sent: 1, gone: 0, skipped: 0 });
  });

  it('malformed enc is skipped (legacy split-model docs land here too)', async () => {
    const deps = makeNotifyDeps({
      fetcher: listFetcher([
        restSubDoc('legacy', ['match:m-push-1'], ''),
        restSubDoc('junk', ['match:m-push-1'], 'garbage'),
        restSubDoc('good', ['match:m-push-1'], 'enc:good'),
      ]),
    });
    const result = await handlePushNotify(notifyBody(), deps);
    expect(result.body).toEqual({ sent: 1, gone: 0, skipped: 2 });
  });

  it('a 410 from the push service deletes that subscription document via REST', async () => {
    const fetcher = listFetcher([
      restSubDoc('gone1', ['match:m-push-1'], 'enc:gone1'),
      restSubDoc('ok1', ['match:m-push-1'], 'enc:ok1'),
    ]);
    const deps = makeNotifyDeps({
      fetcher,
      sender: vi.fn(async (sub: { endpoint: string }) => {
        if (sub.endpoint.endsWith('gone1')) {
          throw Object.assign(new Error('gone'), { statusCode: 410 });
        }
      }),
    });
    const result = await handlePushNotify(notifyBody(), deps);
    expect(result.body).toEqual({ sent: 1, gone: 1, skipped: 0 });
    const deletes = (fetcher as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c) => (c[1] as { method?: string } | undefined)?.method === 'DELETE',
    );
    expect(deletes).toHaveLength(1);
    expect(deletes[0][0]).toContain('/push_subscriptions/gone1');
  });

  it('a non-410 send failure counts as skipped, never as sent', async () => {
    const deps = makeNotifyDeps({
      fetcher: listFetcher([restSubDoc('s1', ['match:m-push-1'], 'enc:s1')]),
      sender: vi.fn(async () => {
        throw Object.assign(new Error('boom'), { statusCode: 500 });
      }),
    });
    const result = await handlePushNotify(notifyBody(), deps);
    expect(result.body).toEqual({ sent: 0, gone: 0, skipped: 1 });
  });

  it('pages through the subscription list until the cap or the last page', async () => {
    const fetcher = vi.fn(async (url: string) => {
      if (url.includes('/live_matches/')) return { ok: true, json: async () => restDoc(NOW) };
      if (url.includes('pageToken=next-page')) {
        return {
          ok: true,
          json: async () => ({ documents: [restSubDoc('p2', ['match:m-push-1'], 'enc:p2')] }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          documents: [restSubDoc('p1', ['match:m-push-1'], 'enc:p1')],
          nextPageToken: 'next-page',
        }),
      };
    });
    const deps = makeNotifyDeps({ fetcher });
    const result = await handlePushNotify(notifyBody(), deps);
    expect(result.body).toEqual({ sent: 2, gone: 0, skipped: 0 });
    expect(deps.sender).toHaveBeenCalledTimes(2);
  });

  it('400 on a bad body, before any network work', async () => {
    const deps = makeNotifyDeps();
    const result = await handlePushNotify({ nope: true }, deps);
    expect(result.status).toBe(400);
    expect(deps.fetcher).not.toHaveBeenCalled();
    expect(deps.sender).not.toHaveBeenCalled();
  });

  it('503 when VAPID or the wrap private key is not configured', async () => {
    const noVapid = makeNotifyDeps({ vapid: null });
    expect(await handlePushNotify(notifyBody(), noVapid)).toEqual({
      status: 503,
      body: { error: 'push-not-configured' },
    });
    const noWrap = makeNotifyDeps({ wrapPrivateKey: null });
    expect(await handlePushNotify(notifyBody(), noWrap)).toEqual({
      status: 503,
      body: { error: 'push-not-configured' },
    });
    expect(noWrap.sender).not.toHaveBeenCalled();
  });

  it('422 when the match document is stale or missing; a future timestamp is clamped fresh', async () => {
    const stale = makeNotifyDeps({
      fetcher: vi.fn(async () => ({
        ok: true,
        json: async () => restDoc(NOW - 10 * 60 * 1000),
      })),
    });
    expect((await handlePushNotify(notifyBody(), stale)).status).toBe(422);
    expect(stale.sender).not.toHaveBeenCalled();

    const future = makeNotifyDeps({
      fetcher: listFetcher([restSubDoc('s1', ['match:m-push-1'], 'enc:s1')]),
    });
    // listFetcher answers the freshness read with restDoc(NOW);
    // swap in a future-dated doc to pin the clamp:
    (future.fetcher as ReturnType<typeof vi.fn>).mockImplementation(
      async (url: string, init?: { method?: string }) => {
        if (init?.method === 'DELETE') return { ok: true, json: async () => ({}) };
        if (url.includes('/live_matches/')) {
          return { ok: true, json: async () => restDoc(NOW + 3_600_000) };
        }
        return {
          ok: true,
          json: async () => ({ documents: [restSubDoc('s1', ['match:m-push-1'], 'enc:s1')] }),
        };
      },
    );
    expect((await handlePushNotify(notifyBody(), future)).status).toBe(200);
  });

  it('502 when the subscription list cannot be read (the client will retry the transition)', async () => {
    const deps = makeNotifyDeps({
      fetcher: vi.fn(async (url: string) => {
        if (url.includes('/live_matches/')) return { ok: true, json: async () => restDoc(NOW) };
        return { ok: false, json: async () => ({}) };
      }),
    });
    const result = await handlePushNotify(notifyBody(), deps);
    expect(result).toEqual({ status: 502, body: { error: 'fan-out-unavailable' } });
    expect(deps.sender).not.toHaveBeenCalled();
  });

  it('with the REAL decryptor, only material encrypted to the wrap key is delivered', async () => {
    const enc = await push.encryptPushSubscriptionMaterial(MATERIAL, WRAP_PUBLIC_B64);
    const deps = makeNotifyDeps({
      fetcher: listFetcher([restSubDoc('real1', ['match:m-push-1'], enc)]),
      decryptor: undefined,
    });
    const result = await handlePushNotify(notifyBody(), deps);
    expect(result.body).toEqual({ sent: 1, gone: 0, skipped: 0 });
    const sender = deps.sender as ReturnType<typeof vi.fn>;
    expect(sender.mock.calls[0][0]).toEqual({
      endpoint: MATERIAL.endpoint,
      keys: { p256dh: MATERIAL.p256dh, auth: MATERIAL.auth },
    });
  });

  // ------------------------------------------------------------------
  // Wave S #5 — authentication + authorization
  // ------------------------------------------------------------------

  it('Wave S #5: 401 when no ID token is presented, before any fan-out', async () => {
    const deps = makeNotifyDeps({
      idToken: null,
      fetcher: listFetcher([restSubDoc('s1', ['match:m-push-1'], 'enc:s1')]),
    });
    const result = await handlePushNotify(notifyBody(), deps);
    expect(result).toEqual({ status: 401, body: { error: 'unauthorized' } });
    expect(deps.sender).not.toHaveBeenCalled();
  });

  it('Wave S #5: 401 when the token fails verification', async () => {
    const deps = makeNotifyDeps({
      idToken: 'tok-forged',
      fetcher: listFetcher([restSubDoc('s1', ['match:m-push-1'], 'enc:s1')]),
    });
    const result = await handlePushNotify(notifyBody(), deps);
    expect(result).toEqual({ status: 401, body: { error: 'unauthorized' } });
    expect(deps.sender).not.toHaveBeenCalled();
  });

  it('Wave S #5: 403 for a signed-in stranger (not owner, not claim holder)', async () => {
    const deps = makeNotifyDeps({
      idToken: 'tok-stranger',
      fetcher: listFetcher([restSubDoc('s1', ['match:m-push-1'], 'enc:s1')]),
    });
    const result = await handlePushNotify(notifyBody(), deps);
    expect(result).toEqual({ status: 403, body: { error: 'forbidden' } });
    expect(deps.sender).not.toHaveBeenCalled();
  });

  it('Wave S #5: 403 when the sharing state names a DIFFERENT claim holder', async () => {
    const fetcher = vi.fn(
      async (url: string, init?: { headers?: Record<string, string> }) => {
        if (url.includes('/live_matches/')) {
          return { ok: true, json: async () => restDoc(NOW) };
        }
        if (url.includes('/sharing/state')) {
          // The claim belongs to someone else entirely.
          return {
            ok: true,
            json: async () => ({
              fields: { activeScorerUid: { stringValue: 'uid-other-scorer' } },
            }),
          };
        }
        if (url.includes('/push_subscriptions')) {
          return {
            ok: true,
            json: async () => ({ documents: [restSubDoc('s1', ['match:m-push-1'], 'enc:s1')] }),
          };
        }
        return { ok: false, json: async () => ({}) };
      },
    );
    const deps = makeNotifyDeps({ idToken: 'tok-scorer', fetcher });
    const result = await handlePushNotify(notifyBody(), deps);
    expect(result.status).toBe(403);
    expect(deps.sender).not.toHaveBeenCalled();
  });

  it('Wave S #5: the claim-holding scorer (via the sharing state) may announce', async () => {
    const seenAuth: (string | undefined)[] = [];
    const fetcher = vi.fn(
      async (url: string, init?: { headers?: Record<string, string>; method?: string }) => {
        if (init?.method === 'DELETE') return { ok: true, json: async () => ({}) };
        if (url.includes('/live_matches/')) {
          return { ok: true, json: async () => restDoc(NOW) };
        }
        if (url.includes('/sharing/state')) {
          // The state read must carry the CALLER's token — the
          // rules admit it only to owner/listed readers.
          seenAuth.push(init?.headers?.Authorization);
          return {
            ok: true,
            json: async () => ({
              fields: { activeScorerUid: { stringValue: 'uid-scorer' } },
            }),
          };
        }
        if (url.includes('/push_subscriptions')) {
          return {
            ok: true,
            json: async () => ({ documents: [restSubDoc('s1', ['match:m-push-1'], 'enc:s1')] }),
          };
        }
        return { ok: false, json: async () => ({}) };
      },
    );
    const deps = makeNotifyDeps({ idToken: 'tok-scorer', fetcher });
    const result = await handlePushNotify(notifyBody(), deps);
    expect(result).toEqual({ status: 200, body: { sent: 1, gone: 0, skipped: 0 } });
    expect(seenAuth).toEqual(['Bearer tok-scorer']);
  });

  // ------------------------------------------------------------------
  // Wave S #15 — kind mode: per-language rendering + grouping
  // ------------------------------------------------------------------

  function kindBody(overrides: Record<string, unknown> = {}) {
    return {
      matchId: 'm-push-1',
      topic: 'match:m-push-1',
      kind: 'wicket',
      params: {
        battingTeam: 'SULTANPUR',
        runs: 62,
        wickets: 2,
        dismissal: 'SAKIB — c SHAKIB b HIMO',
      },
      ...overrides,
    };
  }

  it('Wave S #15: kind mode fans out per-language payloads (missing lang = en)', async () => {
    const deps = makeNotifyDeps({
      fetcher: listFetcher([
        restSubDoc('en1', ['match:m-push-1'], 'enc:en1'),
        restSubDoc('bn1', ['match:m-push-1'], 'enc:bn1', 'bn'),
      ]),
    });
    const result = await handlePushNotify(kindBody(), deps);
    expect(result.body).toEqual({ sent: 2, gone: 0, skipped: 0 });
    const sender = deps.sender as ReturnType<typeof vi.fn>;
    const byEndpoint = new Map(
      sender.mock.calls.map((c) => [(c[0] as { endpoint: string }).endpoint, JSON.parse(c[1] as string)]),
    );
    const en = byEndpoint.get('https://push.example/en1');
    expect(en.title).toBe('WICKET');
    expect(en.body).toBe('SULTANPUR 62/2 — SAKIB — c SHAKIB b HIMO');
    expect(en.tag).toBe('live-wicket-m-push-1');
    expect(en.url).toBe('/live/m-push-1');
    const bn = byEndpoint.get('https://push.example/bn1');
    expect(bn.title).toBe('উইকেট');
    expect(bn.body).toBe('SULTANPUR ৬২/২ — SAKIB — c SHAKIB b HIMO');
    expect(bn.tag).toBe('live-wicket-m-push-1');
  });

  it('Wave S #15: kind validation rejects unknown kinds and incomplete params', async () => {
    const deps = makeNotifyDeps();
    expect(validatePushNotifyBody(kindBody({ kind: 'milestone' }))).toEqual({
      ok: false,
      error: 'bad-kind',
    });
    expect(
      validatePushNotifyBody(kindBody({ params: { battingTeam: 'SULTANPUR', wickets: 2 } })),
    ).toEqual({ ok: false, error: 'bad-params' });
    expect(
      validatePushNotifyBody(kindBody({ params: { battingTeam: 'SULTANPUR', runs: -1, wickets: 2 } })),
    ).toEqual({ ok: false, error: 'bad-params' });
    expect(
      validatePushNotifyBody({ matchId: 'm-push-1', topic: 'match:m-push-1', kind: 'start', params: { teamA: 'A' } }),
    ).toEqual({ ok: false, error: 'bad-params' });
    const rejected = await handlePushNotify(kindBody({ kind: 'milestone' }), deps);
    expect(rejected.status).toBe(400);
    expect(deps.sender).not.toHaveBeenCalled();
  });
});

describe('renderPushNotification — server templates (Wave S #15)', () => {
  it('EN templates reproduce the pre-Wave-S client builders verbatim', () => {
    expect(
      renderPushNotification(
        'start',
        {
          teamA: 'SULTANPUR',
          teamB: 'HUNGRY XI',
          tournamentName: 'NARSINGDI TOPY',
          venue: 'SULTANPUR HIGH SCHOOL Ground',
          statusLine: 'SULTANPUR 62/1 (3.4 ov)',
        },
        'en',
        'm-push-1',
      ),
    ).toEqual({
      title: '🔴 LIVE: SULTANPUR vs HUNGRY XI',
      body: 'NARSINGDI TOPY · SULTANPUR HIGH SCHOOL Ground',
      tag: 'live-start-m-push-1',
    });
    expect(
      renderPushNotification(
        'result',
        { teamA: 'SULTANPUR', teamB: 'HUNGRY XI', resultText: 'HUNGRY XI won by 3 wickets' },
        'en',
        'm-push-1',
      ),
    ).toEqual({
      title: 'SULTANPUR vs HUNGRY XI',
      body: 'HUNGRY XI won by 3 wickets',
      tag: 'live-result-m-push-1',
    });
  });

  it('BN templates translate the framing and convert digits', () => {
    const start = renderPushNotification(
      'start',
      { teamA: 'SULTANPUR', teamB: 'HUNGRY XI', statusLine: 'Match 12 of the league' },
      'bn',
      'm-push-1',
    );
    expect(start.title).toBe('🔴 লাইভ: SULTANPUR বনাম HUNGRY XI');
    expect(start.body).toBe('Match ১২ of the league');
    const result = renderPushNotification(
      'result',
      { teamA: 'SULTANPUR', teamB: 'HUNGRY XI', resultText: 'HUNGRY XI won by 3 wickets' },
      'bn',
      'm-push-1',
    );
    expect(result.title).toBe('SULTANPUR বনাম HUNGRY XI');
    expect(result.body).toBe('HUNGRY XI won by ৩ wickets');
  });
});

describe('verifyFirebaseIdToken — identitytoolkit lookup (Wave S #5)', () => {
  it('POSTs the token to accounts:lookup and returns users[0].localId', async () => {
    const seen: { url: string; body?: string }[] = [];
    const fetcher = vi.fn(async (url: string, init?: { body?: string }) => {
      seen.push({ url, body: init?.body });
      return { ok: true, json: async () => ({ users: [{ localId: 'uid-lookup' }] }) };
    });
    await expect(
      verifyFirebaseIdToken('the-token', { apiKey: 'api-key', projectId: 'proj' }, fetcher),
    ).resolves.toBe('uid-lookup');
    expect(seen[0].url).toContain('identitytoolkit.googleapis.com/v1/accounts:lookup');
    expect(seen[0].url).toContain('key=api-key');
    expect(JSON.parse(seen[0].body ?? '{}')).toEqual({ idToken: 'the-token' });
  });

  it('any failure — bad token response, empty users, network — verifies to null', async () => {
    const firebase = { apiKey: 'api-key', projectId: 'proj' };
    await expect(
      verifyFirebaseIdToken(
        'x',
        firebase,
        vi.fn(async () => ({ ok: false, json: async () => ({}) })),
      ),
    ).resolves.toBeNull();
    await expect(
      verifyFirebaseIdToken(
        'x',
        firebase,
        vi.fn(async () => ({ ok: true, json: async () => ({ users: [] }) })),
      ),
    ).resolves.toBeNull();
    await expect(
      verifyFirebaseIdToken(
        'x',
        firebase,
        vi.fn(async () => {
          throw new Error('network down');
        }),
      ),
    ).resolves.toBeNull();
    await expect(verifyFirebaseIdToken('', firebase, vi.fn())).resolves.toBeNull();
  });

  it('parseLiveDocState reads ownerUid alongside the freshness stamp', () => {
    expect(parseLiveDocState(restDoc(123, 'uid-z'))).toEqual({
      updatedAtMs: 123,
      ownerUid: 'uid-z',
    });
    expect(
      parseLiveDocState({ fields: { updatedAtMs: { integerValue: '5' } } }),
    ).toEqual({ updatedAtMs: 5, ownerUid: null });
    expect(parseLiveDocState({ fields: {} })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Repo file pins: rules + service worker
// ---------------------------------------------------------------------------

describe('firestore.rules — encrypted push model (repo file pin)', () => {
  const rules = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');

  it('locks the subscription document to { topics, enc, updatedAtMs } + optional lang', () => {
    expect(rules).toContain('match /push_subscriptions/{subscriptionId}');
    // Wave S #15: `lang` joins the allowlist, guarded to en/bn.
    expect(rules).toContain("data.keys().hasOnly(['topics', 'enc', 'updatedAtMs', 'lang'])");
    expect(rules).toContain("(data.lang == 'en' || data.lang == 'bn')");
    expect(rules).toContain('data.topics.size() <= 20');
    expect(rules).toContain("data.topics.join(' ').size() <= 1819");
    expect(rules).toContain('data.enc.size() >= 100');
    expect(rules).toContain('data.enc.size() <= 4096');
    expect(rules).toContain('data.updatedAtMs > 0');
    expect(rules).toContain('data.updatedAtMs <= request.time.toMillis() + 300000');
  });

  it('subscriptions are public-read (topics + ciphertext only); endpoints are retired', () => {
    const subBlock = rules.slice(
      rules.indexOf('match /push_subscriptions'),
      rules.indexOf('match /push_endpoints'),
    );
    expect(subBlock).toContain('allow get, list: if true;');
    expect(subBlock).toContain('allow delete: if true;');
    const endBlock = rules.slice(rules.indexOf('match /push_endpoints'));
    expect(endBlock).toContain('allow get, list, create, update, delete: if false;');
    // The plaintext capability fields must not be writable anywhere.
    expect(rules).not.toContain("hasOnly(['endpoint', 'p256dh', 'auth', 'updatedAtMs'])");
  });
});

describe('public/sw.js — push handlers (repo file pin)', () => {
  const sw = fs.readFileSync(path.join(process.cwd(), 'public/sw.js'), 'utf8');

  it('shows notifications on push and routes clicks', () => {
    expect(sw).toContain("self.addEventListener('push'");
    expect(sw).toContain('showNotification');
    expect(sw).toContain("self.addEventListener('notificationclick'");
    expect(sw).toContain('clients.openWindow');
  });

  it('Bug Hunt 4 A-F9: tag replacements re-alert (renotify)', () => {
    expect(sw).toContain('renotify');
  });

  it("Bug Hunt 4 A-F5: only same-origin /live/ paths survive as the click-through url", () => {
    expect(sw).toContain("startsWith('/live/')");
    // Backslash rejection — in the sw.js source the check is
    // written with an escaped backslash.
    expect(sw).toContain("includes('\\\\')");
  });
});
