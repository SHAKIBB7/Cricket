/**
 * Live improvement programme Phase 5 (2026-12-01) — Web Push
 * notifications + follow team.
 *
 * Pins:
 *  - the pure helpers of LivePushService (topics, support matrix,
 *    sha256 doc id, payload builders, transition detection);
 *  - addTopics' Firestore write shape (Bug Hunt 4 split model:
 *    topics-only doc + endpoint doc, same sha256 doc id);
 *  - the scorer-side fan-out (start → team topics deduped, wicket
 *    on a wicket increase only, batched sends, per-item 410 →
 *    both stale docs deleted);
 *  - pushSendCore (the /api/push/send brain): strict validation,
 *    VAPID-absent 503, stale/missing match 422, success passes the
 *    subscription + absolutised payload to the sender, a push
 *    service 404/410 maps to our 410;
 *  - the firestore.rules push_subscriptions block and the sw.js
 *    push handlers (repo file pins, same style as Phase 1).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

const fsMock = vi.hoisted(() => ({
  getDocs: vi.fn(),
  getDoc: vi.fn(),
  setDoc: vi.fn(),
  deleteDoc: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn(() => ({})),
  doc: vi.fn((_db: unknown, ...segments: string[]) => ({ path: segments })),
  query: vi.fn(() => ({})),
  where: vi.fn(() => ({})),
  getDocs: fsMock.getDocs,
  getDoc: fsMock.getDoc,
  setDoc: fsMock.setDoc,
  deleteDoc: fsMock.deleteDoc,
}));

vi.mock('../infrastructure/auth/firebase', () => ({
  firestore: { isMock: true },
  checkFirebaseConfigured: vi.fn().mockReturnValue(true),
}));

import * as push from '../infrastructure/live/LivePushService';
import {
  handlePushSend,
  handlePushSendBatch,
  validatePushSendBody,
  parseLiveDocUpdatedAtMs,
  type PushSendDeps,
} from '../infrastructure/live/pushSendCore';
import type { LiveMatchSnapshot } from '@/domain/live/types';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function innings(wickets: number, runs = 50) {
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
        name: 'SAKIB',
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
    fallOfWickets: wickets > 0 ? [{ score: 62, wicket: wickets, overText: '3.4', player: 'SAKIB' }] : [],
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
    // Pre-fix this returned [] — a session whose first observed
    // publish was already the completed snapshot (scorer reload
    // on the result screen) never announced the result. The
    // persisted notified state (A-F1) keeps it to exactly once.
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
    const next = snapshot({
      innings: [innings(2, 62)],
      current: { ...(snapshot().current as object), runs: 62, wickets: 2 } as never,
    });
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
// Fan-out (scorer side)
// ---------------------------------------------------------------------------

function subDoc(id: string, topics: string[]) {
  // Split model (Bug Hunt 4 D-MED-1): the listable topics
  // document carries ONLY topics; the endpoint material lives in
  // push_endpoints/{id} and is resolved via getDoc (mocked in the
  // fan-out describe below).
  return {
    id,
    data: () => ({
      topics,
      updatedAtMs: 1,
    }),
  };
}

function endpointDocData(id: string) {
  return {
    endpoint: `https://push.example/${id}`,
    p256dh: 'p256dh-key',
    auth: 'auth-key',
    updatedAtMs: 1,
  };
}

function querySnapshotOf(docs: ReturnType<typeof subDoc>[]) {
  return { forEach: (cb: (d: ReturnType<typeof subDoc>) => void) => docs.forEach(cb) };
}

describe('notifyPublishedSnapshot — fan-out', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    push.resetLivePushNotifyState();
    fsMock.getDocs.mockReset();
    fsMock.getDoc
      .mockReset()
      .mockImplementation(async (ref: { path: string[] }) => ({
        exists: () => true,
        data: () => endpointDocData(ref.path[1]),
      }));
    fsMock.deleteDoc.mockReset().mockResolvedValue(undefined);
    fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ results: [] }),
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('start: queries both team topics, dedupes a subscriber of both teams, posts one batch', async () => {
    fsMock.getDocs.mockResolvedValue(querySnapshotOf([subDoc('s1', ['team:SULTANPUR', 'team:HUNGRY XI'])]));
    await push.notifyPublishedSnapshot('m-fan-1', snapshot({ matchId: 'm-fan-1' }));
    expect(fsMock.getDocs).toHaveBeenCalledTimes(2); // one query per team topic
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/push/send');
    const body = JSON.parse((init as { body: string }).body);
    expect(body.matchId).toBe('m-fan-1');
    expect(body.requests).toHaveLength(1);
    expect(body.requests[0].subscription.endpoint).toBe('https://push.example/s1');
    expect(body.requests[0].payload.title).toContain('🔴 LIVE');
  });

  it('wicket: fires on the increase, not again on the next ordinary publish', async () => {
    fsMock.getDocs.mockResolvedValue(querySnapshotOf([subDoc('s1', ['match:m-fan-2'])]));
    await push.notifyPublishedSnapshot('m-fan-2', snapshot({ matchId: 'm-fan-2' }));
    fetchMock.mockClear();
    await push.notifyPublishedSnapshot(
      'm-fan-2',
      snapshot({
        matchId: 'm-fan-2',
        innings: [innings(2, 62)],
        current: { ...(snapshot().current as object), runs: 62, wickets: 2 } as never,
      }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body);
    expect(body.requests[0].payload.title).toBe('WICKET');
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

  it('a per-item 410 in the batch results deletes BOTH split docs of the stale subscription', async () => {
    fsMock.getDocs.mockResolvedValue(querySnapshotOf([subDoc('stale1', ['team:SULTANPUR'])]));
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ results: [{ status: 410 }] }),
    });
    await push.notifyPublishedSnapshot('m-fan-3', snapshot({ matchId: 'm-fan-3' }));
    expect(fsMock.deleteDoc).toHaveBeenCalledTimes(2);
    const paths = fsMock.deleteDoc.mock.calls.map((c) => c[0]);
    expect(paths).toContainEqual({ path: ['push_subscriptions', 'stale1'] });
    expect(paths).toContainEqual({ path: ['push_endpoints', 'stale1'] });
  });

  it('fan-out failures are swallowed (publishing never feels them)', async () => {
    fsMock.getDocs.mockRejectedValue(new Error('permission-denied'));
    await expect(
      push.notifyPublishedSnapshot('m-fan-4', snapshot({ matchId: 'm-fan-4' })),
    ).resolves.toBeUndefined();
  });

  it('Bug Hunt 4 A-F6: 130 subscribers fan out in 3 batched POSTs and every one is attempted', async () => {
    const ids = Array.from({ length: 130 }, (_, i) => `bulk${i}`);
    fsMock.getDocs.mockResolvedValue(
      querySnapshotOf(ids.map((id) => subDoc(id, ['team:SULTANPUR', 'team:HUNGRY XI']))),
    );
    await push.notifyPublishedSnapshot('m-fan-6', snapshot({ matchId: 'm-fan-6' }));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const sizes = fetchMock.mock.calls.map(
      (c) => JSON.parse((c[1] as { body: string }).body).requests.length,
    );
    expect(sizes).toEqual([50, 50, 30]);
  });

  it('a topics doc whose endpoint doc is gone is skipped by the fan-out', async () => {
    fsMock.getDoc.mockImplementation(async (ref: { path: string[] }) =>
      ref.path[1] === 'ghost'
        ? { exists: () => false, data: () => undefined }
        : { exists: () => true, data: () => endpointDocData(ref.path[1]) },
    );
    fsMock.getDocs.mockResolvedValue(
      querySnapshotOf([subDoc('ghost', ['team:SULTANPUR']), subDoc('s1', ['team:SULTANPUR'])]),
    );
    await push.notifyPublishedSnapshot('m-fan-7', snapshot({ matchId: 'm-fan-7' }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body);
    expect(body.requests).toHaveLength(1);
    expect(body.requests[0].subscription.endpoint).toBe('https://push.example/s1');
  });

  it('Bug Hunt 4 A-F7: a rejected subscriber query does not consume the transition', async () => {
    // Start observed with an empty room (state advances).
    fsMock.getDocs.mockResolvedValue(querySnapshotOf([]));
    await push.notifyPublishedSnapshot('m-fan-8', snapshot({ matchId: 'm-fan-8' }));
    // The wicket publish's subscriber query rejects (expired
    // scorer auth): no send, and the transition must NOT be
    // marked notified…
    fsMock.getDocs.mockRejectedValue(new Error('permission-denied'));
    const wicketSnap = snapshot({
      matchId: 'm-fan-8',
      innings: [innings(2, 62)],
      current: { ...(snapshot().current as object), runs: 62, wickets: 2 } as never,
    });
    await push.notifyPublishedSnapshot('m-fan-8', wicketSnap);
    expect(fetchMock).not.toHaveBeenCalled();
    // …so the NEXT publish re-attempts the wicket event.
    fsMock.getDocs.mockResolvedValue(querySnapshotOf([subDoc('s1', ['match:m-fan-8'])]));
    await push.notifyPublishedSnapshot('m-fan-8', wicketSnap);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body);
    expect(body.requests[0].payload.title).toBe('WICKET');
  });

  it('Bug Hunt 4 A-F8: a cold-start completed publish fans out the result exactly once', async () => {
    fsMock.getDocs.mockResolvedValue(querySnapshotOf([subDoc('s1', ['match:m-fan-5'])]));
    const done = snapshot({
      matchId: 'm-fan-5',
      status: 'completed',
      resultText: 'HUNGRY XI won by 3 wickets',
    });
    await push.notifyPublishedSnapshot('m-fan-5', done);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fetchMock.mock.calls[0][1] as { body: string }).body);
    expect(body.requests[0].payload.body).toBe('HUNGRY XI won by 3 wickets');
    await push.notifyPublishedSnapshot('m-fan-5', done);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Bug Hunt 4 A-F1 — notified state persists across reloads
// ---------------------------------------------------------------------------

describe('Bug Hunt 4 A-F1 — notified state survives a reload', () => {
  // One Map-backed localStorage shared by every "page load" in
  // this describe: a reload is simulated by resetting the module
  // registry (fresh in-memory state) over the SAME storage.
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
    fsMock.getDocs
      .mockReset()
      .mockResolvedValue(
        querySnapshotOf([subDoc('s1', ['team:SULTANPUR', 'team:HUNGRY XI', 'match:m-push-1'])]),
      );
    fsMock.getDoc
      .mockReset()
      .mockImplementation(async (ref: { path: string[] }) => ({
        exists: () => true,
        data: () => endpointDocData(ref.path[1]),
      }));
    fsMock.deleteDoc.mockReset().mockResolvedValue(undefined);
    fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ results: [] }),
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('no second start after a reload; wicket and result dedupe survive reloads too', async () => {
    const svc1 = await freshService();
    await svc1.notifyPublishedSnapshot('m-push-1', snapshot());
    expect(fetchMock).toHaveBeenCalledTimes(1); // start fanned out

    const svc2 = await freshService(); // simulated reload
    await svc2.notifyPublishedSnapshot('m-push-1', snapshot());
    expect(fetchMock).toHaveBeenCalledTimes(1); // NO second start

    const wicketSnap = snapshot({
      innings: [innings(2, 62)],
      current: { ...(snapshot().current as object), runs: 62, wickets: 2 } as never,
    });
    await svc2.notifyPublishedSnapshot('m-push-1', wicketSnap);
    expect(fetchMock).toHaveBeenCalledTimes(2); // the wicket still fires

    const svc3 = await freshService(); // another reload
    await svc3.notifyPublishedSnapshot('m-push-1', wicketSnap);
    expect(fetchMock).toHaveBeenCalledTimes(2); // wicket dedupe survived

    const done = snapshot({ status: 'completed', resultText: 'HUNGRY XI won by 3 wickets' });
    await svc3.notifyPublishedSnapshot('m-push-1', done);
    expect(fetchMock).toHaveBeenCalledTimes(3); // result fires once
    await svc3.notifyPublishedSnapshot('m-push-1', done);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('a genuinely new match still fires start after a reload; unpublish clears the record', async () => {
    const svc1 = await freshService();
    await svc1.notifyPublishedSnapshot('m-push-1', snapshot());
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const svc2 = await freshService();
    await svc2.notifyPublishedSnapshot('m-other', snapshot({ matchId: 'm-other' }));
    expect(fetchMock).toHaveBeenCalledTimes(2); // new match → start fires

    // resetLivePushNotifyState (what unpublish calls) forgets the
    // match: a fresh broadcast of it announces again.
    svc2.resetLivePushNotifyState('m-other');
    await svc2.notifyPublishedSnapshot('m-other', snapshot({ matchId: 'm-other' }));
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

// ---------------------------------------------------------------------------
// addTopics — the subscription write
// ---------------------------------------------------------------------------

describe('addTopics', () => {
  const ENDPOINT = 'https://push.example/sub-1';
  const P256DH = `B${'A'.repeat(86)}`;
  const AUTH = 'a'.repeat(22);

  beforeEach(() => {
    fsMock.getDoc.mockReset();
    fsMock.setDoc.mockReset().mockResolvedValue(undefined);
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = P256DH;
    const registration = {
      pushManager: {
        getSubscription: vi.fn().mockResolvedValue({
          endpoint: ENDPOINT,
          toJSON: () => ({ endpoint: ENDPOINT, keys: { p256dh: P256DH, auth: AUTH } }),
        }),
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
    vi.unstubAllGlobals();
  });

  it('writes the two split documents under the sha256 doc id, each with exactly its rules fields', async () => {
    fsMock.getDoc.mockResolvedValue({ exists: () => false });
    await expect(push.addTopics(['match:m-add-1'])).resolves.toBe('ok');
    expect(fsMock.setDoc).toHaveBeenCalledTimes(2);
    const expectedId = createHash('sha256').update(ENDPOINT).digest('hex');
    const topicsCall = fsMock.setDoc.mock.calls.find((c) => c[0].path[0] === 'push_subscriptions');
    const endpointCall = fsMock.setDoc.mock.calls.find((c) => c[0].path[0] === 'push_endpoints');
    expect(topicsCall?.[0]).toEqual({ path: ['push_subscriptions', expectedId] });
    expect(Object.keys(topicsCall?.[1] ?? {}).sort()).toEqual(['topics', 'updatedAtMs']);
    expect(topicsCall?.[1].topics).toEqual(['match:m-add-1']);
    expect(typeof topicsCall?.[1].updatedAtMs).toBe('number');
    expect(endpointCall?.[0]).toEqual({ path: ['push_endpoints', expectedId] });
    expect(Object.keys(endpointCall?.[1] ?? {}).sort()).toEqual(
      ['auth', 'endpoint', 'p256dh', 'updatedAtMs'].sort(),
    );
    expect(endpointCall?.[1].endpoint).toBe(ENDPOINT);
    expect(endpointCall?.[1].p256dh).toBe(P256DH);
    expect(endpointCall?.[1].auth).toBe(AUTH);
  });

  it('merges with existing topics, new ones first (and heals a legacy single-doc shape)', async () => {
    // The existing document is in the pre-split shape (endpoint
    // material inline); its topics still merge, and the writes
    // above rewrite it into the split shape.
    fsMock.getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({
        endpoint: ENDPOINT,
        p256dh: P256DH,
        auth: AUTH,
        topics: ['team:OLD'],
        updatedAtMs: 1,
      }),
    });
    await expect(push.addTopics(['match:m-add-2'])).resolves.toBe('ok');
    const topicsCall = fsMock.setDoc.mock.calls.find((c) => c[0].path[0] === 'push_subscriptions');
    expect(topicsCall?.[1].topics).toEqual(['match:m-add-2', 'team:OLD']);
    expect(Object.keys(topicsCall?.[1] ?? {}).sort()).toEqual(['topics', 'updatedAtMs']);
  });

  it('getOwnTopics returns the topics only when BOTH split documents exist', async () => {
    fsMock.getDoc.mockImplementation(async (ref: { path: string[] }) =>
      ref.path[0] === 'push_subscriptions'
        ? { exists: () => true, data: () => ({ topics: ['match:m-add-1'], updatedAtMs: 1 }) }
        : {
            exists: () => true,
            data: () => ({ endpoint: ENDPOINT, p256dh: P256DH, auth: AUTH, updatedAtMs: 1 }),
          },
    );
    await expect(push.getOwnTopics()).resolves.toEqual(['match:m-add-1']);
  });

  it('getOwnTopics treats a topics doc without its endpoint doc as NOT subscribed', async () => {
    // A legacy pre-split subscription looks exactly like this:
    // topics readable, no push_endpoints counterpart. Reporting
    // [] makes the bell invite a fresh subscribe, which rewrites
    // both documents (self-heal).
    fsMock.getDoc.mockImplementation(async (ref: { path: string[] }) =>
      ref.path[0] === 'push_subscriptions'
        ? {
            exists: () => true,
            data: () => ({
              endpoint: ENDPOINT,
              p256dh: P256DH,
              auth: AUTH,
              topics: ['match:m-add-1'],
              updatedAtMs: 1,
            }),
          }
        : { exists: () => false, data: () => undefined },
    );
    await expect(push.getOwnTopics()).resolves.toEqual([]);
  });

  it('removeTopics down to empty deletes BOTH split documents', async () => {
    fsMock.deleteDoc.mockReset().mockResolvedValue(undefined);
    fsMock.getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({ topics: ['match:m-add-1'], updatedAtMs: 1 }),
    });
    await push.removeTopics(['match:m-add-1']);
    const paths = fsMock.deleteDoc.mock.calls.map((c) => c[0].path);
    expect(paths).toHaveLength(2);
    expect(paths[0][0]).toBe('push_subscriptions');
    expect(paths[1][0]).toBe('push_endpoints');
    expect(paths[0][1]).toBe(paths[1][1]); // same sha256 id
  });
});

// ---------------------------------------------------------------------------
// pushSendCore — the /api/push/send brain
// ---------------------------------------------------------------------------

const NOW = 1_800_000_000_000;
const P256DH = `B${'A'.repeat(86)}`;
const AUTH = 'a'.repeat(22);

function validBody() {
  return {
    subscription: {
      endpoint: 'https://fcm.googleapis.com/fcm/send/xyz',
      keys: { p256dh: P256DH, auth: AUTH },
    },
    payload: { title: 'WICKET', body: 'SULTANPUR 62/2', url: '/live/m-push-1', tag: 'live-wicket-m-push-1' },
    matchId: 'm-push-1',
  };
}

function restDoc(updatedAtMs: number) {
  return { fields: { updatedAtMs: { integerValue: String(updatedAtMs) } } };
}

function makeDeps(overrides: Partial<PushSendDeps> = {}): PushSendDeps {
  return {
    vapid: { subject: 'mailto:test@example.com', publicKey: 'pub', privateKey: 'priv' },
    firebase: { apiKey: 'api-key', projectId: 'proj' },
    fetcher: vi.fn(async () => ({ ok: true, json: async () => restDoc(NOW) })),
    sender: vi.fn(async () => undefined),
    origin: 'https://cricket.example',
    now: NOW,
    ...overrides,
  };
}

describe('validatePushSendBody', () => {
  it('accepts the honest shape', () => {
    const result = validatePushSendBody(validBody());
    expect(result.ok).toBe(true);
  });

  it('rejects a non-https endpoint and an off-origin payload URL', () => {
    const http = validBody();
    http.subscription.endpoint = 'http://example.com/push';
    expect(validatePushSendBody(http)).toEqual({ ok: false, error: 'bad-endpoint' });

    const evil = validBody();
    evil.payload.url = 'https://evil.example/live/m-push-1';
    expect(validatePushSendBody(evil)).toEqual({ ok: false, error: 'bad-url' });

    const protoRelative = validBody();
    protoRelative.payload.url = '//evil.example/live/m-push-1';
    expect(validatePushSendBody(protoRelative)).toEqual({ ok: false, error: 'bad-url' });

    const otherPath = validBody();
    otherPath.payload.url = '/settings';
    expect(validatePushSendBody(otherPath)).toEqual({ ok: false, error: 'bad-url' });
  });

  it('rejects oversized fields and malformed keys', () => {
    const longTitle = validBody();
    longTitle.payload.title = 'x'.repeat(81);
    expect(validatePushSendBody(longTitle)).toEqual({ ok: false, error: 'bad-title' });

    const badKeys = validBody();
    badKeys.subscription.keys.p256dh = 'not base64url!!';
    expect(validatePushSendBody(badKeys)).toEqual({ ok: false, error: 'bad-keys' });

    const badMatch = validBody();
    badMatch.matchId = 'a/b';
    expect(validatePushSendBody(badMatch)).toEqual({ ok: false, error: 'bad-match-id' });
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

describe('handlePushSend', () => {
  it('delivers: sender gets the subscription and the absolutised payload', async () => {
    const deps = makeDeps();
    const result = await handlePushSend(validBody(), deps);
    expect(result).toEqual({ status: 200, body: { ok: true } });
    expect(deps.sender).toHaveBeenCalledTimes(1);
    const [sub, payloadJson] = (deps.sender as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(sub).toEqual(validBody().subscription);
    const payload = JSON.parse(payloadJson as string);
    expect(payload.url).toBe('https://cricket.example/live/m-push-1');
    expect(payload.title).toBe('WICKET');
    expect(payload.tag).toBe('live-wicket-m-push-1');
  });

  it('400 on a bad body, before any network work', async () => {
    const deps = makeDeps();
    const result = await handlePushSend({ nope: true }, deps);
    expect(result.status).toBe(400);
    expect(deps.fetcher).not.toHaveBeenCalled();
    expect(deps.sender).not.toHaveBeenCalled();
  });

  it('503 when VAPID is not configured', async () => {
    const deps = makeDeps({ vapid: null });
    const result = await handlePushSend(validBody(), deps);
    expect(result).toEqual({ status: 503, body: { error: 'push-not-configured' } });
    expect(deps.sender).not.toHaveBeenCalled();
  });

  it('422 when the match document is stale, missing, or unreadable', async () => {
    const stale = makeDeps({
      fetcher: vi.fn(async () => ({ ok: true, json: async () => restDoc(NOW - 10 * 60 * 1000) })),
    });
    expect((await handlePushSend(validBody(), stale)).status).toBe(422);
    expect(stale.sender).not.toHaveBeenCalled();

    const missing = makeDeps({
      fetcher: vi.fn(async () => ({ ok: false, json: async () => ({}) })),
    });
    expect((await handlePushSend(validBody(), missing)).status).toBe(422);

    const boom = makeDeps({
      fetcher: vi.fn(async () => {
        throw new Error('network');
      }),
    });
    expect((await handlePushSend(validBody(), boom)).status).toBe(422);
  });

  it('a future updatedAtMs is clamped (fresh), never fresh-forever', async () => {
    const deps = makeDeps({
      fetcher: vi.fn(async () => ({ ok: true, json: async () => restDoc(NOW + 3_600_000) })),
    });
    expect((await handlePushSend(validBody(), deps)).status).toBe(200);
  });

  it('maps a push-service 404/410 to our 410 so the caller cleans up', async () => {
    const gone = makeDeps({
      sender: vi.fn(async () => {
        throw Object.assign(new Error('gone'), { statusCode: 410 });
      }),
    });
    expect(await handlePushSend(validBody(), gone)).toEqual({
      status: 410,
      body: { error: 'subscription-gone' },
    });

    const failing = makeDeps({
      sender: vi.fn(async () => {
        throw Object.assign(new Error('boom'), { statusCode: 500 });
      }),
    });
    expect((await handlePushSend(validBody(), failing)).status).toBe(502);
  });
});

describe('handlePushSendBatch (Bug Hunt 4 A-F6)', () => {
  function batchBody(count = 2) {
    return {
      matchId: 'm-push-1',
      requests: Array.from({ length: count }, (_, i) => {
        const item = validBody();
        return {
          subscription: {
            endpoint: `https://fcm.googleapis.com/fcm/send/sub${i}`,
            keys: item.subscription.keys,
          },
          payload: item.payload,
        };
      }),
    };
  }

  it('delivers every item under ONE freshness check', async () => {
    const deps = makeDeps();
    const result = await handlePushSendBatch(batchBody(3), deps);
    expect(result.status).toBe(200);
    expect(result.body.results).toEqual([{ status: 200 }, { status: 200 }, { status: 200 }]);
    expect(deps.fetcher).toHaveBeenCalledTimes(1);
    expect(deps.sender).toHaveBeenCalledTimes(3);
  });

  it('reports a per-item 410 so the client can clean up exactly that subscription', async () => {
    const deps = makeDeps({
      sender: vi.fn(async (sub: { endpoint: string }) => {
        if (sub.endpoint.endsWith('sub1')) {
          throw Object.assign(new Error('gone'), { statusCode: 410 });
        }
      }),
    });
    const result = await handlePushSendBatch(batchBody(2), deps);
    expect(result.status).toBe(200);
    expect(result.body.results).toEqual([
      { status: 200 },
      { status: 410, error: 'subscription-gone' },
    ]);
  });

  it('an invalid item fails only itself; the valid items still deliver', async () => {
    const deps = makeDeps();
    const body = batchBody(2);
    (body.requests[0] as { subscription: { endpoint: string } }).subscription.endpoint =
      'http://example.com/push';
    const result = await handlePushSendBatch(body, deps);
    expect(result.status).toBe(200);
    expect(result.body.results).toEqual([{ status: 400, error: 'bad-endpoint' }, { status: 200 }]);
    expect(deps.sender).toHaveBeenCalledTimes(1);
  });

  it('envelope problems fail the whole request before any network work', async () => {
    const deps = makeDeps();
    expect(await handlePushSendBatch({ matchId: 'm-push-1' }, deps)).toEqual({
      status: 400,
      body: { error: 'bad-requests' },
    });
    expect(await handlePushSendBatch({ matchId: 'm-push-1', requests: [] }, deps)).toEqual({
      status: 400,
      body: { error: 'bad-requests' },
    });
    expect((await handlePushSendBatch(batchBody(51), deps)).status).toBe(400);
    expect(await handlePushSendBatch({ matchId: 'a/b', requests: [{}] }, deps)).toEqual({
      status: 400,
      body: { error: 'bad-match-id' },
    });
    expect(deps.fetcher).not.toHaveBeenCalled();
    expect(deps.sender).not.toHaveBeenCalled();
  });

  it('503 when VAPID is not configured; 422 when the match is not live', async () => {
    const unconfigured = makeDeps({ vapid: null });
    expect(await handlePushSendBatch(batchBody(), unconfigured)).toEqual({
      status: 503,
      body: { error: 'push-not-configured' },
    });
    const stale = makeDeps({
      fetcher: vi.fn(async () => ({ ok: true, json: async () => restDoc(NOW - 10 * 60 * 1000) })),
    });
    expect((await handlePushSendBatch(batchBody(), stale)).status).toBe(422);
    expect(stale.sender).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Repo file pins: rules + service worker
// ---------------------------------------------------------------------------

describe('firestore.rules — push split (repo file pin)', () => {
  const rules = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');

  it('locks the topics document to exactly the topics fields (Bug Hunt 4 D-MED-1)', () => {
    expect(rules).toContain('match /push_subscriptions/{subscriptionId}');
    expect(rules).toContain("data.keys().hasOnly(['topics', 'updatedAtMs'])");
    expect(rules).toContain('data.topics.size() <= 20');
    expect(rules).toContain("data.topics.join(' ').size() <= 1819");
    expect(rules).toContain('data.updatedAtMs > 0');
  });

  it('locks the endpoint document shape and keeps the collection unlistable', () => {
    expect(rules).toContain('match /push_endpoints/{endpointId}');
    expect(rules).toContain(
      "data.keys().hasOnly(['endpoint', 'p256dh', 'auth', 'updatedAtMs'])",
    );
    expect(rules).toContain('data.endpoint.size() <= 1000');
    const block = rules.slice(rules.indexOf('match /push_endpoints'));
    expect(block).toContain('allow get: if true;');
    expect(block).toContain('allow list: if false;');
    expect(block).toContain('allow delete: if true;');
  });

  it('topics: get is open; list AND delete require sign-in', () => {
    const block = rules.slice(
      rules.indexOf('match /push_subscriptions'),
      rules.indexOf('match /push_endpoints'),
    );
    expect(block).toContain('allow get: if true;');
    expect(block).toContain('allow list: if isAuthenticated();');
    expect(block).toContain('allow delete: if isAuthenticated();');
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
