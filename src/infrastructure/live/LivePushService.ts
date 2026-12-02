/**
 * LivePushService — Web Push notifications + team following for
 * Live Spectating (Live improvement programme Phase 5, 2026-12-01).
 *
 * Product shape (no Cloud Functions on the Spark plan, so the
 * fan-out lives in the clients):
 * - A viewer who taps the bell on /live/{matchId} (or follows a
 *   team) creates a PushSubscription in their browser and stores it
 *   under the sha256 of the endpoint in TWO collections (split
 *   model, Bug Hunt 4 D-MED-1): `push_subscriptions/{id}` holds
 *   ONLY the topics (`match:<matchId>`, `team:<TEAM NAME>`) — the
 *   document the fan-out can list by query — while
 *   `push_endpoints/{id}` holds the endpoint + keys, the actual
 *   push capability, which is never listable and is resolved one
 *   document at a time during fan-out. (Before the split, one
 *   listable document held both, so any signed-in user could
 *   harvest every subscriber's push capability in bulk.)
 * - Only the SCORER's client knows when something happened. After
 *   each successful live publish, LivePublishService calls
 *   notifyPublishedSnapshot(); this module diffs the snapshot
 *   against the last one it notified for the match and, on a
 *   transition (broadcast start / wicket / result), queries the
 *   subscribers of the relevant topics and POSTs each one to
 *   /api/push/send, which validates the request against the fresh
 *   live document and delivers the encrypted push.
 * - Follow state is ALSO kept locally (localStorage): following a
 *   team works — and badges Home's LIVE NOW list — even where Web
 *   Push itself is unavailable (e.g. iOS Safari before install).
 *
 * Design constraints, same as the rest of the live stack:
 * - Nothing here may ever break scoring, publishing or viewing:
 *   every entry point is guarded, failures are swallowed.
 * - When NEXT_PUBLIC_VAPID_PUBLIC_KEY is absent (local dev, the
 *   Capacitor shell build) support reports 'unconfigured' and the
 *   UI hides — never a dead button.
 */

import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  where,
} from 'firebase/firestore';
import { checkFirebaseConfigured, firestore } from '../auth/firebase';
import type { LiveMatchSnapshot } from '@/domain/live/types';

export const PUSH_SUBSCRIPTIONS_COLLECTION = 'push_subscriptions';
export const PUSH_ENDPOINTS_COLLECTION = 'push_endpoints';
/** Rules cap: a subscription may carry at most 20 topics. */
export const MAX_PUSH_TOPICS = 20;
const FOLLOWED_TEAMS_KEY = 'csp:followedTeams';
const NOTIFIED_STATE_KEY = 'csp:livePushNotified';
const SEND_ROUTE = '/api/push/send';
/** Subscribers per /api/push/send batch POST (Bug Hunt 4 A-F6) —
 * mirrors MAX_PUSH_BATCH_SIZE in pushSendCore. */
const SEND_BATCH_SIZE = 50;

// ---------------------------------------------------------------------------
// Topics + support detection (pure, unit-tested)
// ---------------------------------------------------------------------------

export function matchTopic(matchId: string): string {
  return `match:${matchId}`;
}

export function teamTopic(teamName: string): string {
  return `team:${teamName}`;
}

export type PushSupport = 'supported' | 'unsupported' | 'unconfigured';

export interface PushSupportEnv {
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotification: boolean;
  vapidPublicKey: string | null;
}

/**
 * The support matrix: no VAPID key in the build → 'unconfigured'
 * (the feature is simply off; the UI hides). Key present but the
 * platform lacks any piece (iOS Safari tab without an installed
 * PWA has no PushManager) → 'unsupported' (the UI shows an honest
 * hint). Everything present → 'supported'.
 */
export function detectPushSupport(env: PushSupportEnv): PushSupport {
  if (!env.vapidPublicKey) return 'unconfigured';
  if (!env.hasServiceWorker || !env.hasPushManager || !env.hasNotification) {
    return 'unsupported';
  }
  return 'supported';
}

/** The build's VAPID public key, or null when push is not set up. */
export function getVapidPublicKey(): string | null {
  const key = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  return typeof key === 'string' && key.trim().length > 0 ? key.trim() : null;
}

export function currentPushSupport(): PushSupport {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return 'unsupported';
  }
  return detectPushSupport({
    hasServiceWorker: 'serviceWorker' in navigator,
    hasPushManager: 'PushManager' in window,
    hasNotification: 'Notification' in window,
    vapidPublicKey: getVapidPublicKey(),
  });
}

// ---------------------------------------------------------------------------
// Subscription document id + key encoding (pure helpers)
// ---------------------------------------------------------------------------

/**
 * The push_subscriptions document id: lowercase hex sha256 of the
 * subscription endpoint. Unguessable without knowing the endpoint
 * (which is itself a capability URL), stable across topic changes,
 * and identical for every client of the same browser profile.
 * Async because SubtleCrypto is async — there is deliberately no
 * synchronous fallback hash.
 */
export async function subscriptionDocId(endpoint: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('SubtleCrypto unavailable (insecure context)');
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** VAPID applicationServerKey decoding (base64url → bytes). */
export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

// ---------------------------------------------------------------------------
// Notification payloads + transition detection (pure, unit-tested)
// ---------------------------------------------------------------------------

export interface LivePushPayload {
  title: string;
  body: string;
  /** App-relative path; the send route absolutises it server-side. */
  url: string;
  tag: string;
}

/** Total wickets across all innings of the snapshot. */
export function totalWicketsOf(snapshot: LiveMatchSnapshot): number {
  if (snapshot.innings.length > 0) {
    return snapshot.innings.reduce((sum, inn) => sum + (inn.wickets ?? 0), 0);
  }
  return snapshot.current?.wickets ?? 0;
}

/**
 * The most recent dismissal, e.g. "SAKIB — c SHAKIB b HIMO", from
 * the last fall-of-wicket of the latest innings that has one, using
 * the dismissed batter's dismissal text when the snapshot carries
 * it. Null when no wicket has fallen (or the snapshot predates the
 * fall-of-wickets field).
 */
export function latestDismissalText(snapshot: LiveMatchSnapshot): string | null {
  for (let i = snapshot.innings.length - 1; i >= 0; i -= 1) {
    const inn = snapshot.innings[i];
    const fow = inn.fallOfWickets ?? [];
    if (fow.length === 0) continue;
    const last = fow[fow.length - 1];
    const batter = (inn.batting ?? []).find((b) => b.name === last.player);
    return batter?.dismissalText ? `${last.player} — ${batter.dismissalText}` : last.player;
  }
  return null;
}

export function buildMatchStartPayload(snapshot: LiveMatchSnapshot): LivePushPayload {
  const where = [snapshot.tournamentName, snapshot.venue].filter(Boolean).join(' · ');
  return {
    title: `🔴 LIVE: ${snapshot.teamA} vs ${snapshot.teamB}`,
    body: where || snapshot.statusLine,
    url: `/live/${snapshot.matchId}`,
    tag: `live-start-${snapshot.matchId}`,
  };
}

export function buildWicketPayload(snapshot: LiveMatchSnapshot): LivePushPayload {
  const cur = snapshot.current;
  const score = cur
    ? `${cur.battingTeam} ${cur.runs}/${cur.wickets}`
    : snapshot.statusLine;
  const dismissal = latestDismissalText(snapshot);
  return {
    title: 'WICKET',
    body: dismissal ? `${score} — ${dismissal}` : score,
    url: `/live/${snapshot.matchId}`,
    tag: `live-wicket-${snapshot.matchId}`,
  };
}

export function buildResultPayload(snapshot: LiveMatchSnapshot): LivePushPayload {
  return {
    title: `${snapshot.teamA} vs ${snapshot.teamB}`,
    body: snapshot.resultText ?? snapshot.statusLine,
    url: `/live/${snapshot.matchId}`,
    tag: `live-result-${snapshot.matchId}`,
  };
}

export interface LiveNotifyEvent {
  kind: 'start' | 'wicket' | 'result';
  topics: string[];
  payload: LivePushPayload;
}

/**
 * Which notifications (if any) the move from `prev` to `next`
 * should produce. `prev` is the last snapshot this client actually
 * published (and notified for); null means this match has never
 * been notified from this device — a match already in progress
 * announces as 'start' when its broadcast begins, which is the
 * moment team followers care about, and a match first SEEN
 * already completed announces its result once (Bug Hunt 4 A-F8:
 * the scorer's app was closed when the match ended and reopened
 * onto the completed snapshot — the old code dropped that result
 * on the floor). The persisted notified state (A-F1) is what
 * makes both one-shot announcements survive reloads without ever
 * repeating. A wicket on the final ball is superseded by the
 * result (one push, not two). An ordinary ball produces no event.
 */
export function detectNotifyEvents(
  prev: LiveMatchSnapshot | null,
  next: LiveMatchSnapshot,
): LiveNotifyEvent[] {
  if (!prev) {
    if (next.status === 'completed') {
      return [
        {
          kind: 'result',
          topics: [matchTopic(next.matchId)],
          payload: buildResultPayload(next),
        },
      ];
    }
    if (next.status !== 'live') return [];
    return [
      {
        kind: 'start',
        topics: [teamTopic(next.teamA), teamTopic(next.teamB)],
        payload: buildMatchStartPayload(next),
      },
    ];
  }
  if (next.status === 'completed' && prev.status !== 'completed') {
    return [
      { kind: 'result', topics: [matchTopic(next.matchId)], payload: buildResultPayload(next) },
    ];
  }
  if (next.status === 'live' && totalWicketsOf(next) > totalWicketsOf(prev)) {
    return [
      { kind: 'wicket', topics: [matchTopic(next.matchId)], payload: buildWicketPayload(next) },
    ];
  }
  return [];
}

// ---------------------------------------------------------------------------
// Followed teams (local — works without push)
// ---------------------------------------------------------------------------

/** Parse the stored followed-teams value (pure, unit-tested). */
export function parseFollowedTeams(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((x): x is string => typeof x === 'string' && x.length > 0))];
  } catch {
    return [];
  }
}

export function readFollowedTeams(): string[] {
  try {
    if (typeof window === 'undefined') return [];
    return parseFollowedTeams(window.localStorage.getItem(FOLLOWED_TEAMS_KEY));
  } catch {
    return [];
  }
}

function writeFollowedTeams(teams: string[]): void {
  try {
    if (typeof window === 'undefined') return;
    if (teams.length === 0) window.localStorage.removeItem(FOLLOWED_TEAMS_KEY);
    else window.localStorage.setItem(FOLLOWED_TEAMS_KEY, JSON.stringify(teams));
  } catch {
    // Storage unavailable: following degrades to this session only.
  }
}

// ---------------------------------------------------------------------------
// Browser subscription plumbing
// ---------------------------------------------------------------------------

/** push_subscriptions/{id} — the listable half (topics only). */
interface PushTopicsRecord {
  topics: string[];
  updatedAtMs: number;
}

/** push_endpoints/{id} — the capability half (never listable). */
interface PushEndpointRecord {
  endpoint: string;
  p256dh: string;
  auth: string;
  updatedAtMs: number;
}

function topicsOf(data: unknown): string[] {
  const topics = (data as Partial<PushTopicsRecord> | null)?.topics;
  return Array.isArray(topics) ? topics.filter((x): x is string => typeof x === 'string') : [];
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([
    promise,
    new Promise<null>((resolve) => {
      setTimeout(() => resolve(null), ms);
    }),
  ]);
}

async function getRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing) return existing;
    // The app registers its SW on load; on a cold first paint the
    // registration may land a beat after this call — wait briefly
    // for it rather than reporting a false "no subscription".
    return await withTimeout(navigator.serviceWorker.ready, 3000);
  } catch {
    return null;
  }
}

async function getBrowserSubscription(): Promise<PushSubscription | null> {
  const registration = await getRegistration();
  if (!registration) return null;
  try {
    return await registration.pushManager.getSubscription();
  } catch {
    return null;
  }
}

/** Topics this browser's subscription currently carries. */
export async function getOwnTopics(): Promise<string[]> {
  try {
    if (!checkFirebaseConfigured()) return [];
    const sub = await getBrowserSubscription();
    if (!sub) return [];
    const id = await subscriptionDocId(sub.endpoint);
    const topicsSnap = await getDoc(doc(firestore, PUSH_SUBSCRIPTIONS_COLLECTION, id));
    if (!topicsSnap.exists()) return [];
    // Split model (Bug Hunt 4 D-MED-1): a topics document on its
    // own is not a working subscription — the fan-out resolves
    // the endpoint document separately, and a legacy pre-split
    // subscription (topics written in the old single-document
    // shape, endpoint material inline, no push_endpoints doc)
    // cannot be reached. Report NOT subscribed so the bell
    // invites a fresh subscribe; addTopics then rewrites both
    // documents in the split shape (keeping the legacy topics)
    // and the subscription heals itself.
    const endpointSnap = await getDoc(doc(firestore, PUSH_ENDPOINTS_COLLECTION, id));
    if (!endpointSnap.exists()) return [];
    return topicsOf(topicsSnap.data());
  } catch {
    return [];
  }
}

export type AddTopicsResult = 'ok' | 'denied' | 'unavailable';

/**
 * Ensure a browser PushSubscription exists (asking permission when
 * needed) and merge `topics` into its Firestore document. Never
 * throws.
 */
export async function addTopics(topics: string[]): Promise<AddTopicsResult> {
  try {
    if (currentPushSupport() !== 'supported' || !checkFirebaseConfigured()) {
      return 'unavailable';
    }
    let permission = Notification.permission;
    if (permission === 'default') {
      permission = await Notification.requestPermission();
    }
    if (permission !== 'granted') return 'denied';

    const registration = await getRegistration();
    if (!registration) return 'unavailable';
    let sub = await registration.pushManager.getSubscription();
    if (!sub) {
      const publicKey = getVapidPublicKey();
      if (!publicKey) return 'unavailable';
      sub = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
      });
    }
    const json = sub.toJSON() as {
      endpoint?: string;
      keys?: Record<string, string | undefined>;
    };
    const endpoint = json.endpoint ?? sub.endpoint;
    const p256dh = json.keys?.p256dh;
    const auth = json.keys?.auth;
    if (!endpoint || !p256dh || !auth) return 'unavailable';

    const id = await subscriptionDocId(endpoint);
    const ref = doc(firestore, PUSH_SUBSCRIPTIONS_COLLECTION, id);
    const existing = await getDoc(ref);
    const existingTopics = existing.exists() ? topicsOf(existing.data()) : [];
    // New topics first so the cap keeps what the user just asked
    // for; older topics fall off the end past the rules cap.
    const merged = [...new Set([...topics, ...existingTopics])].slice(0, MAX_PUSH_TOPICS);
    // Split model (Bug Hunt 4 D-MED-1): topics and endpoint
    // material live in separate documents under the same id. The
    // topics write REPLACES the document, so a legacy single-doc
    // subscription is rewritten into the split shape here.
    const now = Date.now();
    const topicsRecord: PushTopicsRecord = { topics: merged, updatedAtMs: now };
    await setDoc(ref, topicsRecord);
    const endpointRecord: PushEndpointRecord = { endpoint, p256dh, auth, updatedAtMs: now };
    await setDoc(doc(firestore, PUSH_ENDPOINTS_COLLECTION, id), endpointRecord);
    return 'ok';
  } catch {
    return 'unavailable';
  }
}

/**
 * Remove `topics` from this browser's subscription document;
 * unsubscribes the browser subscription entirely when no topics
 * remain. Never throws.
 */
export async function removeTopics(topics: string[]): Promise<void> {
  try {
    if (!checkFirebaseConfigured()) return;
    const sub = await getBrowserSubscription();
    if (!sub) return;
    const id = await subscriptionDocId(sub.endpoint);
    const ref = doc(firestore, PUSH_SUBSCRIPTIONS_COLLECTION, id);
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    const current = topicsOf(snap.data());
    const remaining = current.filter((topic) => !topics.includes(topic));
    if (remaining.length === 0) {
      // Full unsubscribe: BOTH split documents go (Bug Hunt 4
      // D-MED-1), then the browser subscription itself.
      await deleteDoc(ref);
      await deleteDoc(doc(firestore, PUSH_ENDPOINTS_COLLECTION, id)).catch(() => undefined);
      await sub.unsubscribe().catch(() => undefined);
      return;
    }
    const topicsRecord: PushTopicsRecord = { topics: remaining, updatedAtMs: Date.now() };
    await setDoc(ref, topicsRecord);
  } catch {
    // Best-effort: a stale topic costs one unwanted notification,
    // never a broken page.
  }
}

/**
 * Follow/unfollow a team: the local list updates immediately
 * (Home badging works with no push at all); when push is usable
 * the team topic is synced onto the subscription so match-start
 * notifications arrive. Following asks notification permission
 * (via addTopics) — a denial leaves the local follow in place.
 * Never throws.
 */
export async function setTeamFollowed(team: string, followed: boolean): Promise<void> {
  const current = readFollowedTeams();
  const next = followed
    ? [...new Set([...current, team])]
    : current.filter((name) => name !== team);
  writeFollowedTeams(next);
  try {
    if (currentPushSupport() !== 'supported') return;
    if (followed) {
      await addTopics([teamTopic(team)]);
    } else {
      await removeTopics([teamTopic(team)]);
    }
  } catch {
    // Local follow already recorded; topic sync is best-effort.
  }
}

// ---------------------------------------------------------------------------
// Scorer-side fan-out (triggered by LivePublishService after a
// successful write — see flushLiveMatchInner)
// ---------------------------------------------------------------------------

/**
 * What this device has already announced for a match. The last
 * notified snapshot is kept in memory for exact in-session
 * diffing; a compact form is ALSO persisted in localStorage
 * (Bug Hunt 4 A-F1): the pre-fix state was memory-only, and the
 * score page republishes when a broadcast session becomes ready,
 * so every scorer page reload / app restart / sign-in cycle
 * re-announced "match started" to both teams' followers. The
 * persisted form is what detectNotifyEvents actually needs from
 * `prev` — its status and its total wicket count.
 */
interface NotifiedState {
  started: boolean;
  wickets: number;
  completed: boolean;
}

const lastNotifiedByMatch = new Map<string, LiveMatchSnapshot>();
let notifiedStoreCache: Map<string, NotifiedState> | null = null;
/** Bound the persisted map (finished broadcasts are cleared on
 * unpublish; this only guards abandoned ones). */
const NOTIFIED_STORE_MAX = 50;

function loadNotifiedStore(): Map<string, NotifiedState> {
  if (notifiedStoreCache) return notifiedStoreCache;
  const store = new Map<string, NotifiedState>();
  try {
    if (typeof window !== 'undefined') {
      const raw = window.localStorage.getItem(NOTIFIED_STATE_KEY);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [matchId, value] of Object.entries(parsed)) {
            if (value === null || typeof value !== 'object') continue;
            const v = value as Partial<NotifiedState>;
            store.set(matchId, {
              started: v.started === true,
              wickets:
                typeof v.wickets === 'number' && Number.isFinite(v.wickets) ? v.wickets : 0,
              completed: v.completed === true,
            });
          }
        }
      }
    }
  } catch {
    // Storage unavailable/corrupt: dedupe degrades to this session.
  }
  notifiedStoreCache = store;
  return store;
}

function persistNotifiedStore(): void {
  if (!notifiedStoreCache) return;
  try {
    if (typeof window === 'undefined') return;
    if (notifiedStoreCache.size === 0) {
      window.localStorage.removeItem(NOTIFIED_STATE_KEY);
    } else {
      window.localStorage.setItem(
        NOTIFIED_STATE_KEY,
        JSON.stringify(Object.fromEntries(notifiedStoreCache)),
      );
    }
  } catch {
    // Best-effort: a failed persist costs at most one repeated
    // announcement after a reload, never a broken publish.
  }
}

/**
 * The previously notified snapshot to diff against: the in-memory
 * one when this session has one, else a synthetic reconstruction
 * from the persisted compact state (detectNotifyEvents reads only
 * `status` and the total wicket count from `prev`), else null —
 * this device has never notified for the match.
 */
function previousNotifiedSnapshot(
  matchId: string,
  next: LiveMatchSnapshot,
): LiveMatchSnapshot | null {
  const inMemory = lastNotifiedByMatch.get(matchId);
  if (inMemory) return inMemory;
  const persisted = loadNotifiedStore().get(matchId);
  if (!persisted) return null;
  return {
    ...next,
    status: persisted.completed ? 'completed' : 'live',
    innings: [],
    current: {
      ...(next.current ?? ({} as NonNullable<LiveMatchSnapshot['current']>)),
      wickets: persisted.wickets,
    },
  } as LiveMatchSnapshot;
}

function advanceNotifiedState(matchId: string, snapshot: LiveMatchSnapshot): void {
  lastNotifiedByMatch.set(matchId, snapshot);
  const store = loadNotifiedStore();
  // Re-insert so the cap evicts the least recently notified.
  store.delete(matchId);
  store.set(matchId, {
    started: true,
    wickets: totalWicketsOf(snapshot),
    completed: snapshot.status === 'completed',
  });
  while (store.size > NOTIFIED_STORE_MAX) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
  persistNotifiedStore();
}

/** Forget notified state (broadcast stopped / signed out). */
export function resetLivePushNotifyState(matchId?: string): void {
  if (matchId) {
    lastNotifiedByMatch.delete(matchId);
    if (loadNotifiedStore().delete(matchId)) persistNotifiedStore();
  } else {
    lastNotifiedByMatch.clear();
    loadNotifiedStore().clear();
    persistNotifiedStore();
  }
}

interface SubscriberDoc {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

async function collectSubscribers(topics: string[]): Promise<SubscriberDoc[]> {
  const ids = new Set<string>();
  for (const topic of topics) {
    const q = query(
      collection(firestore, PUSH_SUBSCRIPTIONS_COLLECTION),
      where('topics', 'array-contains', topic),
    );
    const snap = await getDocs(q);
    snap.forEach((d) => ids.add(d.id));
  }
  // Split model (Bug Hunt 4 D-MED-1): the topics documents carry
  // no endpoint material any more — resolve each id's endpoint
  // document one by one (`get` is open; `list` on push_endpoints
  // is denied for everyone). Ids without a valid endpoint
  // document — legacy pre-split subscriptions, half-written
  // pairs — are skipped; their owners heal on their next visit.
  const subscribers: SubscriberDoc[] = [];
  for (const id of ids) {
    const snap = await getDoc(doc(firestore, PUSH_ENDPOINTS_COLLECTION, id));
    if (!snap.exists()) continue;
    const data = snap.data() as Partial<PushEndpointRecord>;
    if (
      typeof data.endpoint === 'string' &&
      typeof data.p256dh === 'string' &&
      typeof data.auth === 'string'
    ) {
      subscribers.push({ id, endpoint: data.endpoint, p256dh: data.p256dh, auth: data.auth });
    }
  }
  return subscribers;
}

/** Remove BOTH split documents of a subscription. */
async function deleteSubscriptionDocs(id: string): Promise<void> {
  await Promise.all([
    deleteDoc(doc(firestore, PUSH_SUBSCRIPTIONS_COLLECTION, id)).catch(() => undefined),
    deleteDoc(doc(firestore, PUSH_ENDPOINTS_COLLECTION, id)).catch(() => undefined),
  ]);
}

async function sendBatch(
  chunk: SubscriberDoc[],
  payload: LivePushPayload,
  matchId: string,
): Promise<void> {
  try {
    const res = await fetch(SEND_ROUTE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requests: chunk.map((sub) => ({
          subscription: {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          payload,
        })),
        matchId,
      }),
    });
    if (!res.ok) return;
    const data = (await res.json().catch(() => null)) as { results?: unknown } | null;
    const results = Array.isArray(data?.results) ? data.results : null;
    if (!results) return;
    await Promise.all(
      chunk.map(async (sub, i) => {
        const result = results[i] as { status?: unknown } | undefined;
        if (result && result.status === 410) {
          // The push service says this subscription is gone for
          // good — remove both of its documents so it stops
          // costing queries.
          await deleteSubscriptionDocs(sub.id);
        }
      }),
    );
  } catch {
    // Per-batch isolation: one failed batch never blocks the rest
    // of the fan-out, and never reaches the publisher.
  }
}

async function fanOutEvent(event: LiveNotifyEvent, matchId: string): Promise<void> {
  const subscribers = await collectSubscribers(event.topics);
  // Batched sends (Bug Hunt 4 A-F6): one POST per ≤50 subscribers,
  // each with a single match-freshness check server-side. The
  // pre-fix one-POST-per-subscriber fan-out ran into the send
  // route's 120-requests/min/IP limit on any well-followed team
  // and silently dropped every subscriber past the limit.
  for (let i = 0; i < subscribers.length; i += SEND_BATCH_SIZE) {
    await sendBatch(subscribers.slice(i, i + SEND_BATCH_SIZE), event.payload, matchId);
  }
}

/**
 * Called by LivePublishService after a snapshot actually landed in
 * Firestore. Diffs against the last notified snapshot for the
 * match and fans out start / wicket / result notifications.
 * Fire-and-forget by contract: never throws, never blocks.
 */
export async function notifyPublishedSnapshot(
  matchId: string,
  snapshot: LiveMatchSnapshot,
): Promise<void> {
  try {
    const prev = previousNotifiedSnapshot(matchId, snapshot);
    const events = detectNotifyEvents(prev, snapshot);
    if (events.length === 0 || !checkFirebaseConfigured()) {
      advanceNotifiedState(matchId, snapshot);
      return;
    }
    // Claim the transition in memory up front: flushes are
    // fire-and-forget, so a second notify for the same match can
    // start while this fan-out is still in flight — it must diff
    // against the claimed snapshot, not re-detect (and re-send)
    // the same transition.
    lastNotifiedByMatch.set(matchId, snapshot);
    try {
      for (const event of events) {
        await fanOutEvent(event, matchId);
      }
    } catch {
      // Bug Hunt 4 A-F7: the subscriber query failed (expired
      // scorer auth, transient Firestore error) — the transition
      // was never attempted, so roll the claim back and leave the
      // persisted state untouched: the next publish re-detects
      // the transition and retries it. The pre-fix code advanced
      // the state before the fan-out and lost such transitions
      // forever. (Sends themselves stay fire-and-forget per
      // subscriber — sendBatch never throws — so a fanOutEvent
      // that resolves means every subscriber was attempted.)
      if (prev) lastNotifiedByMatch.set(matchId, prev);
      else lastNotifiedByMatch.delete(matchId);
      return;
    }
    advanceNotifiedState(matchId, snapshot);
  } catch {
    // Notifications are decorative for the broadcast: scoring and
    // publishing must never feel this fail.
  }
}

// ---------------------------------------------------------------------------
// React hooks live in livePushHooks.ts — this module is imported by
// LivePublishService, which sits in module graphs that reach
// server code (the PDF route), so it must stay hook-free.
// ---------------------------------------------------------------------------
