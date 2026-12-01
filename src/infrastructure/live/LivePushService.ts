/**
 * LivePushService — Web Push notifications + team following for
 * Live Spectating (Live improvement programme Phase 5, 2026-12-01).
 *
 * Product shape (no Cloud Functions on the Spark plan, so the
 * fan-out lives in the clients):
 * - A viewer who taps the bell on /live/{matchId} (or follows a
 *   team) creates a PushSubscription in their browser and stores it
 *   in the public `push_subscriptions` collection, keyed by the
 *   sha256 of the endpoint, tagged with topics: `match:<matchId>`
 *   and/or `team:<TEAM NAME>`.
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
/** Rules cap: a subscription may carry at most 20 topics. */
export const MAX_PUSH_TOPICS = 20;
const FOLLOWED_TEAMS_KEY = 'csp:followedTeams';
const SEND_ROUTE = '/api/push/send';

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
 * published (and notified for); null means this is the first
 * publish of the session — a match already in progress announces
 * as 'start' when its broadcast begins, which is the moment team
 * followers care about. A wicket on the final ball is superseded
 * by the result (one push, not two). An ordinary ball produces no
 * event.
 */
export function detectNotifyEvents(
  prev: LiveMatchSnapshot | null,
  next: LiveMatchSnapshot,
): LiveNotifyEvent[] {
  if (!prev) {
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

interface PushSubscriptionRecord {
  endpoint: string;
  p256dh: string;
  auth: string;
  topics: string[];
  updatedAtMs: number;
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

/** Topics this browser's subscription doc currently carries. */
export async function getOwnTopics(): Promise<string[]> {
  try {
    if (!checkFirebaseConfigured()) return [];
    const sub = await getBrowserSubscription();
    if (!sub) return [];
    const id = await subscriptionDocId(sub.endpoint);
    const snap = await getDoc(doc(firestore, PUSH_SUBSCRIPTIONS_COLLECTION, id));
    if (!snap.exists()) return [];
    const topics = (snap.data() as PushSubscriptionRecord).topics;
    return Array.isArray(topics) ? topics.filter((x): x is string => typeof x === 'string') : [];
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
    const existingTopics = existing.exists()
      ? ((existing.data() as PushSubscriptionRecord).topics ?? []).filter(
          (x): x is string => typeof x === 'string',
        )
      : [];
    // New topics first so the cap keeps what the user just asked
    // for; older topics fall off the end past the rules cap.
    const merged = [...new Set([...topics, ...existingTopics])].slice(0, MAX_PUSH_TOPICS);
    const record: PushSubscriptionRecord = {
      endpoint,
      p256dh,
      auth,
      topics: merged,
      updatedAtMs: Date.now(),
    };
    await setDoc(ref, record);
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
    const current = ((snap.data() as PushSubscriptionRecord).topics ?? []).filter(
      (x): x is string => typeof x === 'string',
    );
    const remaining = current.filter((topic) => !topics.includes(topic));
    if (remaining.length === 0) {
      await deleteDoc(ref);
      await sub.unsubscribe().catch(() => undefined);
      return;
    }
    const data = snap.data() as PushSubscriptionRecord;
    await setDoc(ref, { ...data, topics: remaining, updatedAtMs: Date.now() });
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

const lastNotifiedByMatch = new Map<string, LiveMatchSnapshot>();

/** Forget notified state (broadcast stopped / signed out). */
export function resetLivePushNotifyState(matchId?: string): void {
  if (matchId) lastNotifiedByMatch.delete(matchId);
  else lastNotifiedByMatch.clear();
}

interface SubscriberDoc extends PushSubscriptionRecord {
  id: string;
}

async function collectSubscribers(topics: string[]): Promise<SubscriberDoc[]> {
  const byId = new Map<string, SubscriberDoc>();
  for (const topic of topics) {
    const q = query(
      collection(firestore, PUSH_SUBSCRIPTIONS_COLLECTION),
      where('topics', 'array-contains', topic),
    );
    const snap = await getDocs(q);
    snap.forEach((d) => {
      if (!byId.has(d.id)) {
        byId.set(d.id, { ...(d.data() as PushSubscriptionRecord), id: d.id });
      }
    });
  }
  return [...byId.values()];
}

async function sendToSubscriber(
  sub: SubscriberDoc,
  payload: LivePushPayload,
  matchId: string,
): Promise<void> {
  try {
    const res = await fetch(SEND_ROUTE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subscription: {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        },
        payload,
        matchId,
      }),
    });
    if (res.status === 410) {
      // The push service says this subscription is gone for good —
      // remove the stale document so it stops costing queries.
      await deleteDoc(doc(firestore, PUSH_SUBSCRIPTIONS_COLLECTION, sub.id)).catch(
        () => undefined,
      );
    }
  } catch {
    // Per-subscriber isolation: one bad endpoint never blocks the
    // rest of the fan-out.
  }
}

async function fanOutEvent(event: LiveNotifyEvent, matchId: string): Promise<void> {
  const subscribers = await collectSubscribers(event.topics);
  await Promise.all(subscribers.map((sub) => sendToSubscriber(sub, event.payload, matchId)));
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
    const prev = lastNotifiedByMatch.get(matchId) ?? null;
    const events = detectNotifyEvents(prev, snapshot);
    // Advance state BEFORE the fan-out so a slow or failing
    // fan-out can never re-notify the same transition twice.
    lastNotifiedByMatch.set(matchId, snapshot);
    if (events.length === 0 || !checkFirebaseConfigured()) return;
    for (const event of events) {
      await fanOutEvent(event, matchId);
    }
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
