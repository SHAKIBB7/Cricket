/**
 * pushSendCore — the testable core of POST /api/push/send (Live
 * improvement programme Phase 5, 2026-12-01; fan-out redesigned
 * by Bug Hunt 5 fix wave P, 2026-12-03).
 *
 * History: the original design had the SCORER's client fan out —
 * it listed subscribers' topics, read every subscriber's endpoint
 * + keys from Firestore, and POSTed each one here for delivery.
 * Bug Hunt 5 (D5-1, HIGH) proved that model indefensible: the
 * topics collection was listable by any signed-in user, the list
 * returns document ids, and the endpoint documents were readable
 * by id — so anyone could harvest EVERY subscriber's complete
 * push capability and push arbitrary notifications from their own
 * server. No rules tweak fixes that while a client must read
 * other people's endpoints, so the fan-out moved here:
 *
 * - Subscriptions live in ONE collection, push_subscriptions/{id}
 *   (id = sha256 of the endpoint), holding only { topics, enc,
 *   updatedAtMs }. `enc` is the endpoint + keys encrypted by the
 *   subscriber's own client to this server's RSA public key
 *   (hybrid: AES-GCM-256 content key, RSA-OAEP-SHA-256 wrapped) —
 *   the collection is public-read and STILL reveals nothing
 *   pushable: topics plus ciphertext.
 * - The scorer's client now POSTs only { matchId, topic, payload }
 *   — no endpoints, no keys, no per-subscriber requests.
 * - This core validates the request, verifies via the public
 *   Firestore REST API that the named match is really live right
 *   now, lists the subscription documents itself, decrypts the
 *   ones carrying the topic with PUSH_WRAP_PRIVATE_KEY, delivers
 *   via web-push (bounded parallelism), and deletes documents
 *   whose push service reports 410/404 gone.
 * - The notification URL is built here from the matchId
 *   (`/live/{matchId}`) — a request can no longer smuggle an
 *   arbitrary click-through path (Bug Hunt 5 A5-7).
 *
 * Everything external (VAPID config, the wrap key, the Firestore
 * fetch/delete, the decryptor, the web-push sender) is injected,
 * so the whole flow is unit-tested without network or a push
 * service.
 */

import { createDecipheriv, createPrivateKey, privateDecrypt, constants } from 'node:crypto';
import { firestoreLiveDocUrl } from './liveOgCard';

export interface PushSendSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PushNotifyPayload {
  title: string;
  body: string;
  tag: string;
}

export interface ValidPushNotify {
  matchId: string;
  topic: string;
  payload: PushNotifyPayload;
}

export type PushNotifyValidation =
  | { ok: true; value: ValidPushNotify }
  | { ok: false; error: string };

const BASE64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;
/** A live document counts as fresh for this long after its last
 * publish (the scorer publishes at least every few seconds while
 * live; five minutes absorbs clock skew and innings breaks). */
export const LIVE_MATCH_FRESH_MS = 5 * 60 * 1000;
/** Team topics are `team:<name>`; the name bound mirrors the
 * client builders and the old single-send validation. */
export const MAX_TEAM_TOPIC_NAME_LENGTH = 90;
/** Fan-out list cap: at most this many subscription documents are
 * read per event (paged through the REST list endpoint). Beyond
 * the cap the oldest pages win — a documented bound, far above
 * any realistic subscriber count for this app. */
export const MAX_SUBSCRIPTION_DOCS = 1000;
const SUBSCRIPTIONS_PAGE_SIZE = 300;
/** Deliveries per parallel chunk (Bug Hunt 5 A5-8: the old batch
 * handler sent strictly sequentially, so one slow push service
 * could hold an invocation until the platform killed it and the
 * tail of the fan-out silently vanished). */
export const FANOUT_CHUNK_SIZE = 10;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedString(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

function isValidMatchId(matchId: unknown): matchId is string {
  return (
    typeof matchId === 'string' &&
    matchId.length >= 1 &&
    matchId.length <= 128 &&
    !/[\s/\\]/.test(matchId)
  );
}

/**
 * A notify topic is either the match's own topic (bound to the
 * envelope matchId — a request cannot announce on another match's
 * topic) or a team topic with a bounded name.
 */
export function isValidNotifyTopic(topic: unknown, matchId: string): topic is string {
  if (typeof topic !== 'string' || topic.length === 0 || topic.length > 128) return false;
  if (topic === `match:${matchId}`) return true;
  if (topic.startsWith('team:')) {
    const name = topic.slice('team:'.length);
    return name.length >= 1 && name.length <= MAX_TEAM_TOPIC_NAME_LENGTH;
  }
  return false;
}

/** Strict validation of the notify request body. */
export function validatePushNotifyBody(body: unknown): PushNotifyValidation {
  if (!isRecord(body)) return { ok: false, error: 'body-not-object' };
  if (!isValidMatchId(body.matchId)) return { ok: false, error: 'bad-match-id' };
  if (!isValidNotifyTopic(body.topic, body.matchId)) return { ok: false, error: 'bad-topic' };
  if (!isRecord(body.payload)) return { ok: false, error: 'bad-payload' };
  const { title, body: payloadBody, tag } = body.payload;
  if (!boundedString(title, 80)) return { ok: false, error: 'bad-title' };
  if (!boundedString(payloadBody, 160)) return { ok: false, error: 'bad-body' };
  if (tag !== undefined && (typeof tag !== 'string' || tag.length > 64)) {
    return { ok: false, error: 'bad-tag' };
  }
  return {
    ok: true,
    value: {
      matchId: body.matchId,
      topic: body.topic,
      payload: { title, body: payloadBody, tag: typeof tag === 'string' ? tag : '' },
    },
  };
}

// ---------------------------------------------------------------------------
// Subscription material validation + decryption of `enc`
// ---------------------------------------------------------------------------

/** The bounds decrypted material must satisfy before it is handed
 * to web-push (the same bounds the old request validation used). */
export function toPushSendSubscription(material: unknown): PushSendSubscription | null {
  if (!isRecord(material)) return null;
  const { endpoint, p256dh, auth } = material;
  if (
    typeof endpoint !== 'string' ||
    endpoint.length > 1000 ||
    !endpoint.startsWith('https://')
  ) {
    return null;
  }
  try {
    new URL(endpoint);
  } catch {
    return null;
  }
  if (
    typeof p256dh !== 'string' ||
    p256dh.length < 40 ||
    p256dh.length > 200 ||
    !BASE64URL_RE.test(p256dh)
  ) {
    return null;
  }
  if (typeof auth !== 'string' || auth.length < 12 || auth.length > 100 || !BASE64URL_RE.test(auth)) {
    return null;
  }
  return { endpoint, keys: { p256dh, auth } };
}

/**
 * Decrypt one subscription's `enc` (the client's hybrid envelope:
 * JSON { k, iv, ct } of base64 — k is the AES-GCM-256 content key
 * wrapped with RSA-OAEP-SHA-256, ct is AES-GCM ciphertext with the
 * 16-byte auth tag appended, exactly as WebCrypto produces it).
 * Null on ANY problem — a malformed document is skipped by the
 * fan-out, never fatal.
 */
export function decryptPushSubscriptionEnc(
  enc: string,
  wrapPrivateKeyPkcs8Base64: string,
): PushSendSubscription | null {
  try {
    const parsed: unknown = JSON.parse(enc);
    if (!isRecord(parsed)) return null;
    const { k, iv, ct } = parsed;
    if (typeof k !== 'string' || typeof iv !== 'string' || typeof ct !== 'string') return null;
    const wrappedKey = Buffer.from(k, 'base64');
    const ivBytes = Buffer.from(iv, 'base64');
    const ctBytes = Buffer.from(ct, 'base64');
    if (wrappedKey.length === 0 || ivBytes.length === 0 || ctBytes.length <= 16) return null;
    const privateKey = createPrivateKey({
      key: Buffer.from(wrapPrivateKeyPkcs8Base64, 'base64'),
      format: 'der',
      type: 'pkcs8',
    });
    const aesKey = privateDecrypt(
      { key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      wrappedKey,
    );
    if (aesKey.length !== 32) return null;
    const decipher = createDecipheriv('aes-256-gcm', aesKey, ivBytes);
    decipher.setAuthTag(ctBytes.subarray(ctBytes.length - 16));
    const plain = Buffer.concat([
      decipher.update(ctBytes.subarray(0, ctBytes.length - 16)),
      decipher.final(),
    ]);
    return toPushSendSubscription(JSON.parse(plain.toString('utf8')));
  } catch {
    return null;
  }
}

/** A decryptor bound to one wrap private key (the deps default). */
export function createEncDecryptor(
  wrapPrivateKeyPkcs8Base64: string,
): (enc: string) => PushSendSubscription | null {
  return (enc) => decryptPushSubscriptionEnc(enc, wrapPrivateKeyPkcs8Base64);
}

// ---------------------------------------------------------------------------
// Firestore REST: live-match freshness + subscription listing
// ---------------------------------------------------------------------------

/** updatedAtMs out of a Firestore REST document response. */
export function parseLiveDocUpdatedAtMs(json: unknown): number | null {
  if (!isRecord(json)) return null;
  const fields = json.fields;
  if (!isRecord(fields)) return null;
  const field = fields.updatedAtMs;
  if (!isRecord(field)) return null;
  const raw = field.integerValue ?? field.doubleValue;
  const value = typeof raw === 'string' ? Number(raw) : raw;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

export type RestFetcher = (
  url: string,
  init?: { method?: string },
) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

/**
 * True only when live_matches/{matchId} exists and its last
 * publish is within LIVE_MATCH_FRESH_MS. A future timestamp (a
 * fast-clock scorer device) is clamped to now, the same D-M1
 * treatment the watch service applies — fresh, never "fresh
 * forever".
 */
export async function checkLiveMatchFresh(
  matchId: string,
  firebase: { apiKey: string; projectId: string },
  fetcher: RestFetcher,
  now: number,
): Promise<boolean> {
  if (!firebase.apiKey || !firebase.projectId) return false;
  try {
    const res = await fetcher(firestoreLiveDocUrl(firebase.projectId, firebase.apiKey, matchId));
    if (!res.ok) return false;
    const updatedAtMs = parseLiveDocUpdatedAtMs(await res.json());
    if (updatedAtMs == null) return false;
    return now - Math.min(updatedAtMs, now) <= LIVE_MATCH_FRESH_MS;
  } catch {
    return false;
  }
}

export interface SubscriptionDoc {
  id: string;
  topics: string[];
  enc: string;
}

function subscriptionsCollectionUrl(
  firebase: { apiKey: string; projectId: string },
  pageToken?: string,
): string {
  const base =
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(firebase.projectId)}` +
    `/databases/(default)/documents/push_subscriptions` +
    `?key=${encodeURIComponent(firebase.apiKey)}&pageSize=${SUBSCRIPTIONS_PAGE_SIZE}`;
  return pageToken ? `${base}&pageToken=${encodeURIComponent(pageToken)}` : base;
}

function subscriptionDocUrl(firebase: { apiKey: string; projectId: string }, id: string): string {
  return (
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(firebase.projectId)}` +
    `/databases/(default)/documents/push_subscriptions/${encodeURIComponent(id)}` +
    `?key=${encodeURIComponent(firebase.apiKey)}`
  );
}

/** One page of a Firestore REST list response → our doc shape. */
export function parsePushSubscriptionsListPage(json: unknown): {
  docs: SubscriptionDoc[];
  nextPageToken: string | null;
} {
  if (!isRecord(json)) return { docs: [], nextPageToken: null };
  const rawDocs = Array.isArray(json.documents) ? json.documents : [];
  const docs: SubscriptionDoc[] = [];
  for (const raw of rawDocs) {
    if (!isRecord(raw) || typeof raw.name !== 'string' || !isRecord(raw.fields)) continue;
    const id = raw.name.split('/').pop() ?? '';
    if (!id) continue;
    const topicsField = raw.fields.topics;
    const values =
      isRecord(topicsField) && isRecord(topicsField.arrayValue)
        ? topicsField.arrayValue.values
        : undefined;
    const topics = Array.isArray(values)
      ? values
          .map((v) => (isRecord(v) && typeof v.stringValue === 'string' ? v.stringValue : null))
          .filter((v): v is string => v !== null)
      : [];
    const encField = raw.fields.enc;
    const enc =
      isRecord(encField) && typeof encField.stringValue === 'string' ? encField.stringValue : '';
    docs.push({ id, topics, enc });
  }
  return {
    docs,
    nextPageToken: typeof json.nextPageToken === 'string' ? json.nextPageToken : null,
  };
}

/** Page through the whole collection, up to MAX_SUBSCRIPTION_DOCS. */
export async function listPushSubscriptions(
  firebase: { apiKey: string; projectId: string },
  fetcher: RestFetcher,
): Promise<SubscriptionDoc[]> {
  const all: SubscriptionDoc[] = [];
  let pageToken: string | undefined;
  while (all.length < MAX_SUBSCRIPTION_DOCS) {
    const res = await fetcher(subscriptionsCollectionUrl(firebase, pageToken));
    if (!res.ok) throw new Error('subscriptions-list-failed');
    const page = parsePushSubscriptionsListPage(await res.json());
    all.push(...page.docs);
    if (!page.nextPageToken) break;
    pageToken = page.nextPageToken;
  }
  return all.slice(0, MAX_SUBSCRIPTION_DOCS);
}

// ---------------------------------------------------------------------------
// The fan-out
// ---------------------------------------------------------------------------

/** The web-push delivery call, injected so tests can observe it. */
export type PushSender = (
  subscription: PushSendSubscription,
  payloadJson: string,
) => Promise<void>;

export interface PushSendDeps {
  vapid: { subject: string; publicKey: string; privateKey: string } | null;
  /** PUSH_WRAP_PRIVATE_KEY (PKCS8, base64) — required to decrypt
   * subscription material; absent → the route is unconfigured. */
  wrapPrivateKey: string | null;
  firebase: { apiKey: string; projectId: string };
  fetcher: RestFetcher;
  sender: PushSender;
  /** Decrypt one `enc`; injectable for tests. Defaults to the
   * RSA-OAEP/AES-GCM implementation bound to wrapPrivateKey. */
  decryptor?: (enc: string) => PushSendSubscription | null;
  now: number;
}

export interface PushSendResult {
  status: number;
  body: Record<string, unknown>;
}

function isGoneError(error: unknown): boolean {
  const statusCode = (error as { statusCode?: unknown } | null)?.statusCode;
  return statusCode === 404 || statusCode === 410;
}

/**
 * The whole notify flow: validate → configured? → match really
 * live? → list → filter by topic → decrypt + deliver with bounded
 * parallelism → delete the documents the push service says are
 * gone. The response carries COUNTS ONLY ({ sent, gone, skipped })
 * — endpoints never leave the server.
 */
export async function handlePushNotify(
  body: unknown,
  deps: PushSendDeps,
): Promise<PushSendResult> {
  const validation = validatePushNotifyBody(body);
  if (!validation.ok) return { status: 400, body: { error: validation.error } };
  if (!deps.vapid || !deps.wrapPrivateKey) {
    return { status: 503, body: { error: 'push-not-configured' } };
  }

  const { matchId, topic, payload } = validation.value;
  const fresh = await checkLiveMatchFresh(matchId, deps.firebase, deps.fetcher, deps.now);
  if (!fresh) return { status: 422, body: { error: 'match-not-live' } };

  let docs: SubscriptionDoc[];
  try {
    docs = await listPushSubscriptions(deps.firebase, deps.fetcher);
  } catch {
    return { status: 502, body: { error: 'fan-out-unavailable' } };
  }

  const decrypt = deps.decryptor ?? createEncDecryptor(deps.wrapPrivateKey);
  // The click-through URL is built HERE from the matchId — the
  // request payload carries no URL at all (Bug Hunt 5 A5-7).
  const payloadJson = JSON.stringify({ ...payload, url: `/live/${matchId}` });
  const targets = docs.filter((d) => d.topics.includes(topic));

  let sent = 0;
  let gone = 0;
  let skipped = 0;
  for (let i = 0; i < targets.length; i += FANOUT_CHUNK_SIZE) {
    const chunk = targets.slice(i, i + FANOUT_CHUNK_SIZE);
    await Promise.allSettled(
      chunk.map(async (target) => {
        const subscription = decrypt(target.enc);
        if (!subscription) {
          // Malformed/legacy material (including pre-encryption
          // split-model documents, which carry no enc at all):
          // skipped, and left in place — its owner heals it by
          // re-subscribing from the bell.
          skipped += 1;
          return;
        }
        try {
          await deps.sender(subscription, payloadJson);
          sent += 1;
        } catch (error) {
          if (isGoneError(error)) {
            gone += 1;
            // The push service says this subscription is gone for
            // good — remove its document so it stops costing
            // reads. Best-effort: a failed delete is retried by
            // the next event's 410.
            try {
              await deps.fetcher(subscriptionDocUrl(deps.firebase, target.id), {
                method: 'DELETE',
              });
            } catch {
              // Cleanup is opportunistic; delivery already happened.
            }
          } else {
            skipped += 1;
          }
        }
      }),
    );
  }
  return { status: 200, body: { sent, gone, skipped } };
}
