/**
 * LivePushService — Web Push notifications + team following for
 * Live Spectating (Live improvement programme Phase 5, 2026-12-01;
 * fan-out redesigned by Bug Hunt 5 fix wave P, 2026-12-03).
 *
 * Product shape (no Cloud Functions on the Spark plan):
 * - A viewer who taps the bell on /live/{matchId} (or follows a
 *   team) creates a PushSubscription in their browser and stores
 *   it in ONE document, `push_subscriptions/{id}` (id = sha256 of
 *   the endpoint), holding only { topics, enc, updatedAtMs }.
 *   `enc` is the endpoint + keys encrypted by THIS client to the
 *   server's RSA public key (hybrid: a random AES-GCM-256 content
 *   key encrypts the material; the content key is wrapped with
 *   RSA-OAEP-SHA-256). The collection is public-read and still
 *   reveals nothing pushable — topics plus ciphertext. Only the
 *   send route's PUSH_WRAP_PRIVATE_KEY can unwrap it.
 * - History: the fan-out originally lived in the scorer's client
 *   (it read everyone's endpoints and POSTed them to the route),
 *   and Bug Hunt 4's split model (topics here, endpoints in a
 *   second unlistable collection) tried to contain that. Bug
 *   Hunt 5 (D5-1, HIGH) showed the split was still defeated —
 *   the listable topics documents hand out the very ids the
 *   endpoint documents are keyed by — so the fan-out moved
 *   server-side: NO client reads another user's subscription any
 *   more. This module only ever touches its OWN document.
 * - Only the SCORER's client knows when something happened. After
 *   each successful live publish, LivePublishService calls
 *   notifyPublishedSnapshot(); this module diffs the snapshot
 *   against the last one it notified for the match and, on a
 *   transition (broadcast start / wicket / result), POSTs one
 *   small request per event topic to /api/push/send, which
 *   verifies the match is live and fans out server-side.
 * - Follow state is ALSO kept locally (localStorage): following a
 *   team works — and badges Home's LIVE NOW list — even where Web
 *   Push itself is unavailable (e.g. iOS Safari before install).
 *
 * Design constraints, same as the rest of the live stack:
 * - Nothing here may ever break scoring, publishing or viewing:
 *   every entry point is guarded, failures are swallowed.
 * - When NEXT_PUBLIC_VAPID_PUBLIC_KEY or
 *   NEXT_PUBLIC_PUSH_WRAP_PUBLIC_KEY is absent (local dev, the
 *   Capacitor shell build) support reports 'unconfigured' and the
 *   UI hides — never a dead button.
 *
 * Wave S (2026-12-05 audit fix-all):
 * - #5: the notify POST now carries the publisher's Firebase ID
 *   token (Authorization: Bearer) — the send route verifies it
 *   and authorizes the uid against the match's owner / claim
 *   holder. No signed-in user → the send is SKIPPED (and
 *   reported), never sent unauthenticated.
 * - #15: notify requests use the kind+params contract — the
 *   server renders title/body per recipient language. The
 *   subscription document carries this browser's `lang` (the
 *   app's current language at subscribe / re-put time) so the
 *   fan-out can group by it.
 * - #11: failure paths report through the in-house error
 *   reporter (reportPushFailure — once per failure site per
 *   session, context tag only, never payloads or endpoints).
 *   Paths that stay silent carry a comment saying why.
 *
 * Bug Hunt 6 fix wave 2 (2026-12-05):
 * - BH6-41: addTopics enforces BOTH rules caps on the merged
 *   topic list (count ≤ 20 AND joined length ≤ 1819) and refuses
 *   locally when the requested topics alone break the joined
 *   bound — a document the rules would deny is never written.
 * - BH6-58: getOwnTopics (the subscription-state load the bell
 *   runs on page load) re-puts this browser's subscription
 *   document once per app load, and rebuilds it from the locally
 *   followed teams when a wipe deleted it — mass-deleted
 *   subscriptions self-heal without user interaction.
 */

import { deleteDoc, doc, getDoc, setDoc } from 'firebase/firestore';
import { auth, checkFirebaseConfigured, firestore } from '../auth/firebase';
import { reportError } from '@/lib/errorReporter';
import type { LiveMatchSnapshot } from '@/domain/live/types';
import { playerNameKey } from '@/domain/cricket/formatters';

// ---------------------------------------------------------------------------
// Failure reporting (Wave S #11)
// ---------------------------------------------------------------------------

/**
 * Sites that have already reported this session. Push failures
 * recur on every publish while a cause persists (a dead network,
 * a signed-out publisher); the ring buffer holds 50 entries for
 * ALL app errors, so one report per distinct failure site is the
 * budget — the site tag identifies the operation, and no
 * payloads, endpoints or tokens are ever included.
 */
const reportedPushFailureSites = new Set<string>();

function reportPushFailure(source: string, error: unknown): void {
  if (reportedPushFailureSites.has(source)) return;
  reportedPushFailureSites.add(source);
  reportError(error, source);
}

const PUSH_SUBSCRIPTIONS_COLLECTION = 'push_subscriptions';
/** Rules caps (firestore.rules isValidPushSubscription): a
 * subscription may carry at most 20 topics, AND their joined
 * length — topics.join(' ') — may not exceed 1819 chars. The
 * client enforces BOTH locally (BH6-41): a document the rules
 * will deny must never be written, and a follow that can never
 * sync must never be reported as applied. */
const MAX_PUSH_TOPICS = 20;
const MAX_PUSH_TOPICS_JOINED_LENGTH = 1819;
const FOLLOWED_TEAMS_KEY = 'csp:followedTeams';
const NOTIFIED_STATE_KEY = 'csp:livePushNotified';
const SEND_ROUTE = '/api/push/send';

/**
 * Where notify requests POST. NEXT_PUBLIC_PUSH_SEND_URL points the
 * client at the Cloudflare Push Worker
 * (https://cricprobd-push.taimurshakib7.workers.dev) when set per
 * platform; unset/blank keeps the same-origin Next route, so
 * behaviour is identical until a platform opts in.
 */
export function getPushSendUrl(): string {
  const url = process.env.NEXT_PUBLIC_PUSH_SEND_URL;
  return typeof url === 'string' && url.trim().length > 0 ? url.trim() : SEND_ROUTE;
}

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

/**
 * The server's RSA wrap public key (SPKI, base64), or null when
 * the encrypted-subscription half of push is not set up. Without
 * it a client cannot store a subscription the send route could
 * ever decrypt, so support degrades exactly like the
 * VAPID-unconfigured path (Bug Hunt 5 fix wave P).
 */
function getPushWrapPublicKey(): string | null {
  const key = process.env.NEXT_PUBLIC_PUSH_WRAP_PUBLIC_KEY;
  return typeof key === 'string' && key.trim().length > 0 ? key.trim() : null;
}

export function currentPushSupport(): PushSupport {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return 'unsupported';
  }
  // Both keys are configuration: VAPID for delivery, the wrap key
  // for storable subscriptions. Either missing → 'unconfigured'.
  const configured = getVapidPublicKey() !== null && getPushWrapPublicKey() !== null;
  return detectPushSupport({
    hasServiceWorker: 'serviceWorker' in navigator,
    hasPushManager: 'PushManager' in window,
    hasNotification: 'Notification' in window,
    vapidPublicKey: configured ? getVapidPublicKey() : null,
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

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const raw = atob(base64.replace(/\s+/g, ''));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

// ---------------------------------------------------------------------------
// Subscription material encryption (Bug Hunt 5 fix wave P)
// ---------------------------------------------------------------------------

export interface PushSubscriptionMaterial {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * Encrypt subscription material for the send route: a random
 * AES-GCM-256 content key encrypts the JSON material (random IV;
 * WebCrypto appends the auth tag, which the server splits off),
 * and the content key is wrapped with the server's RSA-2048
 * public key (RSA-OAEP, SHA-256). Serialised as one JSON string
 * { k, iv, ct } of base64 parts — the `enc` field of the
 * subscription document. Only the holder of PUSH_WRAP_PRIVATE_KEY
 * (the send route) can ever read it back.
 */
export async function encryptPushSubscriptionMaterial(
  material: PushSubscriptionMaterial,
  wrapPublicKeySpkiBase64: string,
): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('SubtleCrypto unavailable (insecure context)');
  const rsaKey = await subtle.importKey(
    'spki',
    base64ToBytes(wrapPublicKeySpkiBase64) as BufferSource,
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['encrypt'],
  );
  const aesKey = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, [
    'encrypt',
    'decrypt',
  ]);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const cipherText = new Uint8Array(
    await subtle.encrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      aesKey,
      new TextEncoder().encode(JSON.stringify(material)),
    ),
  );
  const rawAesKey = new Uint8Array(await subtle.exportKey('raw', aesKey));
  const wrappedKey = new Uint8Array(
    await subtle.encrypt({ name: 'RSA-OAEP' }, rsaKey, rawAesKey as BufferSource),
  );
  return JSON.stringify({
    k: bytesToBase64(wrappedKey),
    iv: bytesToBase64(iv),
    ct: bytesToBase64(cipherText),
  });
}

// ---------------------------------------------------------------------------
// Notification payloads + transition detection (pure, unit-tested)
// ---------------------------------------------------------------------------

export interface LivePushPayload {
  title: string;
  body: string;
  /** App-relative path; the send route builds the delivered URL
   * from the matchId itself — this field is informational. */
  url: string;
  tag: string;
}

/** Total wickets across all innings of the snapshot. */
function totalWicketsOf(snapshot: LiveMatchSnapshot): number {
  if (snapshot.innings.length > 0) {
    return snapshot.innings.reduce((sum, inn) => sum + (inn.wickets ?? 0), 0);
  }
  return snapshot.current?.wickets ?? 0;
}

/**
 * The most recent dismissed batter's NAME, from the last
 * fall-of-wicket of the latest innings that has one. Null when no
 * wicket has fallen (or the snapshot predates the
 * fall-of-wickets field).
 */
function latestDismissedPlayer(snapshot: LiveMatchSnapshot): string | null {
  for (let i = snapshot.innings.length - 1; i >= 0; i -= 1) {
    const fow = snapshot.innings[i].fallOfWickets ?? [];
    if (fow.length === 0) continue;
    return fow[fow.length - 1].player;
  }
  return null;
}

/**
 * The most recent dismissal, e.g. "SAKIB — c SHAKIB b HIMO", from
 * the last fall-of-wicket of the latest innings that has one, using
 * the dismissed batter's dismissal text when the snapshot carries
 * it. Null when no wicket has fallen.
 */
function latestDismissalText(snapshot: LiveMatchSnapshot): string | null {
  for (let i = snapshot.innings.length - 1; i >= 0; i -= 1) {
    const inn = snapshot.innings[i];
    const fow = inn.fallOfWickets ?? [];
    if (fow.length === 0) continue;
    const last = fow[fow.length - 1];
    const batter = (inn.batting ?? []).find((b) => playerNameKey(b.name) === playerNameKey(last.player));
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

/**
 * In-memory mirror of the followed list (Bug Hunt 5 C5-6): once
 * any follow/unfollow has happened this session, reads consult
 * the mirror first, so a localStorage write that throws (private
 * mode, quota) cannot silently diverge the UI from the effective
 * list — the follow lasts the session either way, and
 * setTeamFollowed reports the list it actually applied.
 */
let followedTeamsMirror: string[] | null = null;

export function readFollowedTeams(): string[] {
  if (followedTeamsMirror) return [...followedTeamsMirror];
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
    // Storage unavailable: following degrades to this session only
    // (the mirror above keeps the session consistent regardless).
  }
}

// ---------------------------------------------------------------------------
// Browser subscription plumbing (own document only)
// ---------------------------------------------------------------------------

/** Languages a subscription can request (Wave S #15) — mirrors
 * the app's Language type and the send route's PushLang. */
export type PushLang = 'en' | 'bn';

/**
 * The language THIS browser's subscription documents should
 * carry: the app's persisted language preference
 * (LanguageContext's `preferred_language` key), read directly —
 * this module is hook-free by design, so it cannot consume the
 * context. Anything unreadable or unrecognised degrades to 'en',
 * the fan-out's own default.
 *
 * Refresh points (Wave S #15): the value is stamped when the
 * document is (re)written — subscribe (addTopics) and every
 * topic-change re-put (removeTopics). A language switch alone
 * does not re-put: LanguageContext sits in the root layout and
 * importing this module there would drag the Firestore SDK into
 * the shell chunk, so the stored lang converges on the user's
 * next bell/follow interaction instead.
 */
export function currentPushLang(): PushLang {
  try {
    if (typeof window === 'undefined') return 'en';
    return window.localStorage.getItem('preferred_language') === 'bn' ? 'bn' : 'en';
  } catch {
    return 'en';
  }
}

/** push_subscriptions/{own id} — topics + encrypted material. */
interface PushSubscriptionRecord {
  topics: string[];
  enc: string;
  updatedAtMs: number;
  /** Wave S #15: recipient language for server-side templates. */
  lang: PushLang;
}

function topicsOf(data: unknown): string[] {
  const topics = (data as Partial<PushSubscriptionRecord> | null)?.topics;
  return Array.isArray(topics) ? topics.filter((x): x is string => typeof x === 'string') : [];
}

function encOf(data: unknown): string | null {
  const enc = (data as Partial<PushSubscriptionRecord> | null)?.enc;
  return typeof enc === 'string' && enc.length > 0 ? enc : null;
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
    // Environment probe (Wave S #11: deliberately silent) — a
    // missing/failed registration is a platform state, not an app
    // failure; callers surface their own operation's failure.
    return null;
  }
}

async function getBrowserSubscription(): Promise<PushSubscription | null> {
  const registration = await getRegistration();
  if (!registration) return null;
  try {
    return await registration.pushManager.getSubscription();
  } catch {
    // Environment probe, deliberately silent (see getRegistration).
    return null;
  }
}

/** This browser subscription's push material, or null. */
function subscriptionMaterial(sub: PushSubscription): PushSubscriptionMaterial | null {
  const json = sub.toJSON() as {
    endpoint?: string;
    keys?: Record<string, string | undefined>;
  };
  const endpoint = json.endpoint ?? sub.endpoint;
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!endpoint || !p256dh || !auth) return null;
  return { endpoint, p256dh, auth };
}

/**
 * Encrypt this browser's subscription material for storage, or
 * null when the wrap key is not configured / encryption fails —
 * in which case no valid subscription document can be written.
 */
async function encryptOwnMaterial(sub: PushSubscription): Promise<string | null> {
  const wrapKey = getPushWrapPublicKey();
  if (!wrapKey) return null;
  const material = subscriptionMaterial(sub);
  if (!material) return null;
  try {
    return await encryptPushSubscriptionMaterial(material, wrapKey);
  } catch (error) {
    // Wave S #11: encryption failing means no valid subscription
    // can be written at all — worth one report (site-tagged, no
    // material) instead of the old silent null.
    reportPushFailure('live-push:encrypt-material', error);
    return null;
  }
}

/**
 * Bug Hunt 6 BH6-46/BH6-47: the tri-state outcome of
 * deleteOwnPushSubscription. The old boolean collapsed two
 * very different "nothing deleted" cases into `true`:
 *  - 'deleted': this browser had a live subscription and its
 *    document was deleted (or Firebase is not configured, so
 *    no document can exist anywhere for this app).
 *  - 'failed': a delete was attempted and failed — the caller
 *    surfaces a warning (the account deletion still completes;
 *    an orphaned notification document must not block erasure).
 *  - 'no-live-subscription-here': THIS browser has no live
 *    PushSubscription, so no document could be deleted from
 *    here. A document may still exist for the user's OTHER
 *    devices — underivable once the Auth user is gone — so the
 *    caller warns when local state (e.g. followed teams) says
 *    a subscription likely exists elsewhere, and stays silent
 *    for a user who plainly never subscribed.
 */
export type DeleteOwnPushSubscriptionResult =
  | 'deleted'
  | 'failed'
  | 'no-live-subscription-here';

/**
 * Wave Y1 (audit #25): delete THIS device's own subscription
 * document outright and unsubscribe the browser subscription —
 * the account-deletion flow's push step. Unlike removeTopics
 * (topic bookkeeping for a living account), nothing here is
 * preserved: the document goes even when its topics cannot be
 * read (e.g. a legacy split-model document), because the account
 * it notifies for is being deleted. Best-effort and never
 * throws; resolves with the tri-state outcome above (BH6-46/47).
 */
export async function deleteOwnPushSubscription(): Promise<DeleteOwnPushSubscriptionResult> {
  try {
    if (!checkFirebaseConfigured()) return 'deleted';
    const sub = await getBrowserSubscription();
    if (!sub) return 'no-live-subscription-here';
    const id = await subscriptionDocId(sub.endpoint);
    await deleteDoc(doc(firestore, PUSH_SUBSCRIPTIONS_COLLECTION, id));
    await sub.unsubscribe().catch(() => undefined);
    return 'deleted';
  } catch (error) {
    reportPushFailure('live-push:delete-own-subscription', error);
    return 'failed';
  }
}

/**
 * BH6-58: whether this app load has already attempted the
 * subscription self-heal re-put (see healOwnSubscriptionDoc).
 * Module scope IS the app-load scope — the flag deliberately
 * lives and dies with the page's module instance.
 */
let ownSubscriptionHealAttempted = false;

/**
 * BH6-58 self-heal: re-put this browser's subscription document,
 * at most once per app load. The subscription collection is
 * public-read with an open delete (the send route's 410 cleanup
 * and signed-out self-removal need it), so one unauthenticated
 * loop can delete EVERY subscription document — and before this
 * heal, a wiped user stayed unsubscribed silently forever: the
 * browser subscription was alive, the bell simply never lit
 * again. Re-putting on load makes a wipe self-repairing without
 * any user interaction.
 *
 * The re-put is idempotent: same document id, the SAME topics
 * the caller passes in (the stored document's own topics, or
 * the locally followed teams when the document is gone), fresh
 * `enc` re-encrypted from the live browser subscription (the
 * stored ciphertext when re-encryption is unavailable), the
 * current language, and a fresh updatedAtMs. Best-effort and
 * never throws: a failed heal is retried on the next app load,
 * and the read that triggered it keeps its own result either
 * way.
 */
async function healOwnSubscriptionDoc(
  sub: PushSubscription,
  ref: ReturnType<typeof doc>,
  topics: string[],
  storedEnc: string | null,
): Promise<void> {
  if (ownSubscriptionHealAttempted) return;
  ownSubscriptionHealAttempted = true;
  try {
    const enc = (await encryptOwnMaterial(sub)) ?? storedEnc;
    if (!enc) return;
    const record: PushSubscriptionRecord = {
      topics,
      enc,
      updatedAtMs: Date.now(),
      lang: currentPushLang(),
    };
    await setDoc(ref, record);
  } catch {
    // Deliberately silent (the removeTopics precedent): the heal
    // is opportunistic maintenance riding a read; its failure
    // changes nothing the caller was about to report, and the
    // next app load retries it.
  }
}

/** Topics this browser's subscription currently carries. */
export async function getOwnTopics(): Promise<string[]> {
  try {
    if (!checkFirebaseConfigured()) return [];
    const sub = await getBrowserSubscription();
    if (!sub) return [];
    const id = await subscriptionDocId(sub.endpoint);
    const ref = doc(firestore, PUSH_SUBSCRIPTIONS_COLLECTION, id);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      // BH6-58: the browser subscription is alive but its
      // document is gone (a mass delete, or a 410 cleanup that
      // raced a re-put). The topics the client still knows are
      // its locally followed teams — rebuild the document from
      // them so the follows resume without the user re-tapping
      // anything. Match-bell topics live only in the document
      // and cannot be reconstructed locally; the bell honestly
      // reads unsubscribed and one tap re-subscribes those.
      const localTopics = readFollowedTeams().map(teamTopic);
      if (localTopics.length > 0) {
        await healOwnSubscriptionDoc(sub, ref, localTopics, null);
      }
      return localTopics;
    }
    // A document without usable `enc` is not a working
    // subscription under the server-side fan-out — legacy
    // split-model documents (topics only, endpoint material in
    // the retired push_endpoints collection) are exactly that.
    // Report NOT subscribed so the bell invites a fresh
    // subscribe; addTopics then rewrites the document in the
    // encrypted shape (keeping the legacy topics) and the
    // subscription heals itself.
    const storedEnc = encOf(snap.data());
    if (!storedEnc) return [];
    const topics = topicsOf(snap.data());
    // BH6-58: refresh the live document once per app load (same
    // topics, fresh stamp) — a wipe that lands later is undone
    // by the next load's missing-document branch above, and a
    // document an attacker merely aged or overwrote with a
    // same-id forgery is restored to this browser's own shape.
    await healOwnSubscriptionDoc(sub, ref, topics, storedEnc);
    return topics;
  } catch (error) {
    // Wave S #11: a failed read makes the bell render as
    // unsubscribed — report once so the state is diagnosable.
    reportPushFailure('live-push:own-topics', error);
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
    const material = subscriptionMaterial(sub);
    if (!material) return 'unavailable';
    const enc = await encryptOwnMaterial(sub);
    if (!enc) return 'unavailable';

    const id = await subscriptionDocId(material.endpoint);
    const ref = doc(firestore, PUSH_SUBSCRIPTIONS_COLLECTION, id);
    const existing = await getDoc(ref);
    const existingTopics = existing.exists() ? topicsOf(existing.data()) : [];
    // New topics first so the caps keep what the user just asked
    // for; older topics fall off the end past the rules caps. The
    // write REPLACES the document, so a legacy split-model
    // document is rewritten into the encrypted shape here.
    // BH6-41: BOTH rules caps are enforced — the count cap trims
    // the tail, then the joined-length cap trims it further. If
    // the REQUESTED topics alone still break the joined bound
    // (one enormous team name, or more requested topics than the
    // count cap), the merge refuses outright: writing anyway
    // would produce a document the rules deny (and a follow the
    // UI believes but the server never stores), and silently
    // dropping a just-requested topic while reporting 'ok' is
    // the same lie in the other direction.
    const requested = [...new Set(topics)];
    let merged = [...new Set([...topics, ...existingTopics])].slice(0, MAX_PUSH_TOPICS);
    while (
      merged.length > requested.length &&
      merged.join(' ').length > MAX_PUSH_TOPICS_JOINED_LENGTH
    ) {
      merged = merged.slice(0, -1);
    }
    if (
      merged.join(' ').length > MAX_PUSH_TOPICS_JOINED_LENGTH ||
      requested.some((topic) => !merged.includes(topic))
    ) {
      return 'unavailable';
    }
    const record: PushSubscriptionRecord = {
      topics: merged,
      enc,
      updatedAtMs: Date.now(),
      lang: currentPushLang(),
    };
    await setDoc(ref, record);
    return 'ok';
  } catch (error) {
    // Wave S #11: subscribe failures were invisible — the bell
    // just stayed off. One site-tagged report, no payload.
    reportPushFailure('live-push:add-topics', error);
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
      // Full unsubscribe: the one document goes, then the browser
      // subscription itself.
      await deleteDoc(ref);
      await sub.unsubscribe().catch(() => undefined);
      return;
    }
    // The update must carry a valid `enc` (the rules require the
    // full shape): re-encrypt from the live browser subscription
    // when possible, else preserve the stored ciphertext — the
    // material it wraps has not changed.
    const enc = (await encryptOwnMaterial(sub)) ?? encOf(snap.data());
    if (!enc) return;
    const record: PushSubscriptionRecord = {
      topics: remaining,
      enc,
      updatedAtMs: Date.now(),
      lang: currentPushLang(),
    };
    await setDoc(ref, record);
  } catch {
    // Best-effort (Wave S #11: deliberately silent — the intent
    // is documented here): a stale topic costs one unwanted
    // notification, never a broken page.
  }
}

/**
 * Follow/unfollow a team: the local list updates immediately
 * (Home badging works with no push at all); when push is usable
 * the team topic is synced onto the subscription so match-start
 * notifications arrive. Following asks notification permission
 * (via addTopics) — a denial leaves the local follow in place.
 * Resolves with the EFFECTIVE followed list after the operation
 * (Bug Hunt 5 C5-6): the in-memory mirror backs the result, so a
 * localStorage write failure cannot make the reported list
 * diverge from what the session will actually honour. Never
 * throws.
 */
export async function setTeamFollowed(team: string, followed: boolean): Promise<string[]> {
  const current = readFollowedTeams();
  const next = followed
    ? [...new Set([...current, team])]
    : current.filter((name) => name !== team);
  followedTeamsMirror = next;
  writeFollowedTeams(next);
  try {
    if (currentPushSupport() === 'supported') {
      if (followed) {
        await addTopics([teamTopic(team)]);
      } else {
        await removeTopics([teamTopic(team)]);
      }
    }
  } catch {
    // Local follow already recorded; topic sync is best-effort.
  }
  return [...next];
}

// ---------------------------------------------------------------------------
// Scorer-side notify trigger (called by LivePublishService after a
// successful write — see flushLiveMatchInner). The fan-out itself
// is server-side now; this module only detects transitions and
// POSTs one small request per event topic.
// ---------------------------------------------------------------------------

/**
 * What this device has already announced for a match. The last
 * notified snapshot is kept in memory for exact in-session
 * diffing; a compact form is ALSO persisted in localStorage
 * (Bug Hunt 4 A-F1): the pre-fix state was memory-only, and the
 * score page republishes when a broadcast session becomes ready,
 * so every scorer page reload / app restart / sign-in cycle
 * re-announced "match started" to both teams' followers.
 *
 * Bug Hunt 5 follow-ups:
 * - A5-3: the persisted store is RE-READ from localStorage on
 *   every lookup instead of being cached per tab — two tabs (or
 *   two module instances) sharing one storage now diff against
 *   the freshest persisted state, so a transition one tab already
 *   announced is not announced again by the other. The in-memory
 *   copy survives only as a fallback for unreadable storage.
 * - A5-4: the state also remembers WHICH wickets were announced
 *   (wicket count + dismissed batter), so an undo followed by
 *   re-scoring the same wicket does not re-announce it, while a
 *   different batter falling at the same count still does.
 * - A5-6: the persisted map's size cap never evicts a match that
 *   is live in this session (see advanceNotifiedState).
 */
interface NotifiedState {
  started: boolean;
  wickets: number;
  completed: boolean;
  /** Identities of wickets already announced for this match. */
  wicketIds: string[];
}

const lastNotifiedByMatch = new Map<string, LiveMatchSnapshot>();
const notifiedStateByMatch = new Map<string, NotifiedState>();
/** Matches this session has notified for and not since
 * unpublished — their persisted state is eviction-proof (A5-6). */
const liveNotifiedMatches = new Set<string>();
/** Fallback copy of the persisted store, used only when
 * localStorage itself is unreadable (A5-3). */
let notifiedStoreFallback: Map<string, NotifiedState> | null = null;
/** Bound the persisted map (finished broadcasts are cleared on
 * unpublish; this only guards abandoned ones). */
const NOTIFIED_STORE_MAX = 50;
/** Bound the remembered wicket identities per match (two full
 * innings plus super overs stay well under this). */
const MAX_NOTIFIED_WICKET_IDS = 64;

function sanitizeNotifiedState(value: unknown): NotifiedState | null {
  if (value === null || typeof value !== 'object') return null;
  const v = value as Partial<NotifiedState>;
  return {
    started: v.started === true,
    wickets: typeof v.wickets === 'number' && Number.isFinite(v.wickets) ? v.wickets : 0,
    completed: v.completed === true,
    wicketIds: Array.isArray(v.wicketIds)
      ? v.wicketIds
          .filter((x): x is string => typeof x === 'string')
          .slice(-MAX_NOTIFIED_WICKET_IDS)
      : [],
  };
}

/**
 * Read the persisted notified store FRESH from localStorage
 * (A5-3). Storage that throws (or a corrupt value) degrades to
 * the in-memory fallback copy, which every successful read and
 * write refreshes.
 */
function readNotifiedStore(): Map<string, NotifiedState> {
  let raw: string | null = null;
  let readable = false;
  try {
    if (typeof window !== 'undefined') {
      raw = window.localStorage.getItem(NOTIFIED_STATE_KEY);
      readable = true;
    }
  } catch {
    readable = false;
  }
  if (readable) {
    const store = new Map<string, NotifiedState>();
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [matchId, value] of Object.entries(parsed)) {
            const state = sanitizeNotifiedState(value);
            if (state) store.set(matchId, state);
          }
        }
      } catch {
        // Corrupt value: dedupe restarts from empty rather than
        // throwing — the fallback below still gets this store.
      }
    }
    notifiedStoreFallback = store;
    return store;
  }
  if (!notifiedStoreFallback) notifiedStoreFallback = new Map<string, NotifiedState>();
  return notifiedStoreFallback;
}

function persistNotifiedStore(store: Map<string, NotifiedState>): void {
  notifiedStoreFallback = store;
  try {
    if (typeof window === 'undefined') return;
    if (store.size === 0) {
      window.localStorage.removeItem(NOTIFIED_STATE_KEY);
    } else {
      window.localStorage.setItem(NOTIFIED_STATE_KEY, JSON.stringify(Object.fromEntries(store)));
    }
  } catch {
    // Best-effort: a failed persist costs at most one repeated
    // announcement after a reload, never a broken publish.
  }
}

/** A synthetic `prev` snapshot carrying exactly what
 * detectNotifyEvents reads from the persisted compact state. */
function syntheticPrevFromState(
  state: NotifiedState,
  next: LiveMatchSnapshot,
): LiveMatchSnapshot {
  return {
    ...next,
    status: state.completed ? 'completed' : 'live',
    innings: [],
    current: {
      ...(next.current ?? ({} as NonNullable<LiveMatchSnapshot['current']>)),
      wickets: state.wickets,
    },
  } as LiveMatchSnapshot;
}

interface PreviousNotified {
  snapshot: LiveMatchSnapshot | null;
  state: NotifiedState | null;
}

/**
 * The previously notified snapshot + compact state to diff
 * against: the in-memory pair when this session has one, else a
 * synthetic reconstruction from the persisted state, else nulls —
 * this device has never notified for the match. When the
 * persisted state is FURTHER ADVANCED than this tab's in-memory
 * snapshot (another tab announced more), the persisted state wins
 * (A5-3).
 */
function previousNotified(matchId: string, next: LiveMatchSnapshot): PreviousNotified {
  const persisted = readNotifiedStore().get(matchId) ?? null;
  const inMemory = lastNotifiedByMatch.get(matchId);
  if (inMemory) {
    if (
      persisted &&
      ((persisted.completed && inMemory.status !== 'completed') ||
        persisted.wickets > totalWicketsOf(inMemory))
    ) {
      return { snapshot: syntheticPrevFromState(persisted, next), state: persisted };
    }
    return { snapshot: inMemory, state: notifiedStateByMatch.get(matchId) ?? persisted };
  }
  if (persisted) {
    return { snapshot: syntheticPrevFromState(persisted, next), state: persisted };
  }
  return { snapshot: null, state: null };
}

/** The identity of the wicket a snapshot's latest fall represents
 * (A5-4): its ordinal plus the dismissed batter when the snapshot
 * carries one, so the same dismissal re-scored after an undo is
 * recognisable, and a different dismissal at the same ordinal is
 * not mistaken for it. */
function wicketIdentityOf(snapshot: LiveMatchSnapshot): string {
  return `${totalWicketsOf(snapshot)}:${latestDismissedPlayer(snapshot) ?? ''}`;
}

function advanceNotifiedState(
  matchId: string,
  snapshot: LiveMatchSnapshot,
  firedWicketIds: string[] = [],
): void {
  lastNotifiedByMatch.set(matchId, snapshot);
  const prevState = notifiedStateByMatch.get(matchId) ?? readNotifiedStore().get(matchId) ?? null;
  const state: NotifiedState = {
    started: true,
    wickets: totalWicketsOf(snapshot),
    completed: snapshot.status === 'completed',
    wicketIds: [...new Set([...(prevState?.wicketIds ?? []), ...firedWicketIds])].slice(
      -MAX_NOTIFIED_WICKET_IDS,
    ),
  };
  notifiedStateByMatch.set(matchId, state);
  liveNotifiedMatches.add(matchId);
  const store = readNotifiedStore();
  // Re-insert so the cap evicts the least recently notified.
  store.delete(matchId);
  store.set(matchId, state);
  while (store.size > NOTIFIED_STORE_MAX) {
    // A5-6: never evict a match that is live in this session —
    // the pre-fix LRU dropped exactly the state whose loss
    // re-announces a live match after a reload. If every entry
    // is live, the store exceeds the cap instead.
    const evictable = [...store.keys()].find((id) => id !== matchId && !liveNotifiedMatches.has(id));
    if (evictable === undefined) break;
    store.delete(evictable);
  }
  persistNotifiedStore(store);
}

/** Forget notified state (broadcast stopped / signed out). */
export function resetLivePushNotifyState(matchId?: string): void {
  // A new broadcast session may report its failures afresh
  // (Wave S #11's once-per-session budget resets with it).
  reportedPushFailureSites.clear();
  if (matchId) {
    lastNotifiedByMatch.delete(matchId);
    notifiedStateByMatch.delete(matchId);
    liveNotifiedMatches.delete(matchId);
    const store = readNotifiedStore();
    if (store.delete(matchId)) persistNotifiedStore(store);
  } else {
    lastNotifiedByMatch.clear();
    notifiedStateByMatch.clear();
    liveNotifiedMatches.clear();
    persistNotifiedStore(new Map());
  }
}

/**
 * The publisher's Firebase ID token for the send route (Wave S
 * #5). Publishers are always signed in — Go Live requires an
 * account — so a null here means the session vanished mid-match;
 * the caller skips the send rather than POSTing unauthenticated.
 */
async function currentPushIdToken(): Promise<string | null> {
  try {
    const user = auth?.currentUser ?? null;
    if (!user) return null;
    const token = await user.getIdToken();
    return typeof token === 'string' && token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

/**
 * Template params for a kind-mode notify request (Wave S #15) —
 * the structural twin of pushSendCore's PushNotifyParams (this
 * module must not import the server core: it drags node:crypto
 * into client module graphs). Optional snapshot fields are
 * carried only when present, never as explicit nulls.
 */
export interface LiveNotifyParams {
  teamA?: string;
  teamB?: string;
  tournamentName?: string;
  venue?: string;
  statusLine?: string;
  battingTeam?: string;
  runs?: number;
  wickets?: number;
  dismissal?: string;
  resultText?: string;
}

export type LiveNotifyRequest = {
  kind: LiveNotifyEvent['kind'];
  params: LiveNotifyParams;
};

/**
 * Build the request body core for one event: kind+params from
 * the snapshot (the server renders per recipient language).
 *
 * Bug Hunt 6 BH6-04b: there is NO legacy fallback any more.
 * The wicket branch used to fall back to a pre-rendered
 * { payload: { title, body } } request when the snapshot had
 * no `current` block — but the send route has rejected that
 * shape with a 422 since Bug Hunt 6 wave 2 (BH6-04), so the
 * POST failed, the notify claim rolled back, and the SAME
 * transition retried on every publish forever. A wicket
 * without `current` now builds its params from the latest
 * innings summary (team / runs / wickets — everything the
 * server template requires); when neither source can form a
 * valid kind request, this returns null and the caller SKIPS
 * the notify (the transition is consumed, not retried).
 */
function buildNotifyRequest(
  event: LiveNotifyEvent,
  snapshot: LiveMatchSnapshot,
): LiveNotifyRequest | null {
  if (event.kind === 'start') {
    return {
      kind: 'start',
      params: {
        teamA: snapshot.teamA,
        teamB: snapshot.teamB,
        ...(snapshot.tournamentName ? { tournamentName: snapshot.tournamentName } : {}),
        ...(snapshot.venue ? { venue: snapshot.venue } : {}),
        statusLine: snapshot.statusLine,
      },
    };
  }
  if (event.kind === 'result') {
    return {
      kind: 'result',
      params: {
        teamA: snapshot.teamA,
        teamB: snapshot.teamB,
        ...(snapshot.resultText ? { resultText: snapshot.resultText } : {}),
        statusLine: snapshot.statusLine,
      },
    };
  }
  const dismissal = latestDismissalText(snapshot);
  const cur = snapshot.current;
  if (cur) {
    return {
      kind: 'wicket',
      params: {
        battingTeam: cur.battingTeam,
        runs: cur.runs,
        wickets: cur.wickets,
        ...(dismissal ? { dismissal } : {}),
        statusLine: snapshot.statusLine,
      },
    };
  }
  // No `current` block (a snapshot shape the live builder can
  // produce around innings breaks): the latest innings summary
  // carries the same three values the wicket template needs.
  const latest = snapshot.innings[snapshot.innings.length - 1];
  if (
    latest &&
    typeof latest.team === 'string' &&
    typeof latest.runs === 'number' &&
    typeof latest.wickets === 'number'
  ) {
    return {
      kind: 'wicket',
      params: {
        battingTeam: latest.team,
        runs: latest.runs,
        wickets: latest.wickets,
        ...(dismissal ? { dismissal } : {}),
        statusLine: snapshot.statusLine,
      },
    };
  }
  return null;
}

/**
 * POST one notify event to the send route — one request per
 * event topic, carrying no subscription material at all: the
 * route verifies the caller's ID token (Wave S #5), confirms the
 * match is live, authorizes the caller, and fans out server-side
 * (rendering per recipient language in kind mode, Wave S #15).
 * Throws on a non-OK response so the caller can roll the claim
 * back (the transition is retried by the next publish). With no
 * signed-in user the send is skipped — reported once, then
 * thrown like any other failure so the transition stays
 * unconsumed and a later signed-in publish retries it.
 */
async function postNotifyEvent(event: LiveNotifyEvent, snapshot: LiveMatchSnapshot): Promise<void> {
  const token = await currentPushIdToken();
  if (!token) {
    reportPushFailure(
      'live-push:notify-no-auth',
      new Error('notify skipped: publisher is not signed in'),
    );
    throw new Error('push notify skipped: not signed in');
  }
  const request = buildNotifyRequest(event, snapshot);
  if (!request) {
    // BH6-04b: no valid kind request can be formed from this
    // snapshot — skip the notify WITHOUT throwing, so the
    // caller consumes the transition instead of retrying an
    // unformattable send on every publish.
    return;
  }
  for (const topic of event.topics) {
    const res = await fetch(getPushSendUrl(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ matchId: snapshot.matchId, topic, ...request }),
    });
    if (!res.ok) throw new Error(`push send failed (${res.status})`);
  }
}

/**
 * Called by LivePublishService after a snapshot actually landed in
 * Firestore. Diffs against the last notified snapshot for the
 * match and triggers start / wicket / result notifications.
 * Fire-and-forget by contract: never throws, never blocks.
 */
export async function notifyPublishedSnapshot(
  matchId: string,
  snapshot: LiveMatchSnapshot,
): Promise<void> {
  try {
    const prev = previousNotified(matchId, snapshot);
    let events = detectNotifyEvents(prev.snapshot, snapshot);
    // Bug Hunt 5 A5-4: an undo followed by re-scoring the SAME
    // wicket produces a fresh wickets-increase diff, but the
    // dismissal was already announced — suppress it. A different
    // batter falling at the same count has a different identity
    // and still announces.
    let firedWicketIds: string[] = [];
    if (events.some((e) => e.kind === 'wicket')) {
      const identity = wicketIdentityOf(snapshot);
      if (prev.state?.wicketIds.includes(identity)) {
        events = events.filter((e) => e.kind !== 'wicket');
      } else {
        firedWicketIds = [identity];
      }
    }
    if (events.length === 0 || !checkFirebaseConfigured()) {
      advanceNotifiedState(matchId, snapshot, firedWicketIds);
      return;
    }
    // Claim the transition in memory up front: flushes are
    // fire-and-forget, so a second notify for the same match can
    // start while this POST is still in flight — it must diff
    // against the claimed snapshot, not re-detect (and re-send)
    // the same transition.
    lastNotifiedByMatch.set(matchId, snapshot);
    try {
      for (const event of events) {
        await postNotifyEvent(event, snapshot);
      }
    } catch (error) {
      // Wave S #11: a rejected fan-out used to vanish into this
      // rollback — now it leaves one site-tagged report (the
      // no-auth skip reports its own, more specific site in
      // postNotifyEvent; both are once-per-session).
      reportPushFailure('live-push:notify-send', error);
      // The send route rejected the fan-out (or the network
      // failed): the transition was never announced, so roll the
      // claim back and leave the persisted state untouched — the
      // next publish re-detects the transition and retries it.
      // Bug Hunt 5 A5-2: the rollback is COMPARE-AND-RESTORE —
      // it only restores when the in-memory state is still the
      // snapshot THIS notify claimed. The Bug Hunt 4 A-F7 version
      // restored unconditionally, so a slow failing notify could
      // clobber a newer notify's advance and re-send its wicket.
      if (lastNotifiedByMatch.get(matchId) === snapshot) {
        if (prev.snapshot) lastNotifiedByMatch.set(matchId, prev.snapshot);
        else lastNotifiedByMatch.delete(matchId);
      }
      return;
    }
    advanceNotifiedState(matchId, snapshot, firedWicketIds);
  } catch {
    // Notifications are decorative for the broadcast: scoring and
    // publishing must never feel this fail. (Wave S #11: the
    // specific failure sites inside — send, encryption, reads —
    // report themselves; this outer guard stays silent by design.)
  }
}

// ---------------------------------------------------------------------------
// React hooks live in livePushHooks.ts — this module is imported by
// LivePublishService, which sits in module graphs that reach
// server code (the PDF route), so it must stay hook-free.
// ---------------------------------------------------------------------------
