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
 *
 * Wave S (2026-12-05 audit fix-all) closes three more items:
 * - #5 AUTHENTICATION + AUTHORIZATION. The route was callable by
 *   anyone who knew a live matchId, with caller-supplied text —
 *   arbitrary notifications to a match's followers or ANY team
 *   topic. Now the caller must present a Firebase ID token
 *   (verified against identitytoolkit accounts:lookup — no
 *   firebase-admin dependency), and the verified uid must be the
 *   live document's ownerUid or the claim-holding scorer of the
 *   match (read from matches/{id}/sharing/state with the caller's
 *   own token attached, so the rules themselves gate the read).
 *   The per-IP rate limit in the route stays as a secondary guard.
 * - #15 SERVER-SIDE TEMPLATES + RECIPIENT LANGUAGE. The preferred
 *   request shape is now { matchId, topic, kind, params } — the
 *   caller names the event, this core renders title/body per
 *   subscription language (`lang` on the subscription document,
 *   'en' when absent) from the templates below. The legacy
 *   { payload: { title, body, tag } } shape from an authenticated
 *   caller still works and is delivered as-is to every language,
 *   so a not-yet-updated publisher client keeps its push.
 */

import { createDecipheriv, createPrivateKey, privateDecrypt, constants } from 'node:crypto';
import { firestoreLiveDocUrl } from './liveOgCard';
import { toBnDigits } from '@/domain/live/commentary';

export interface PushSendSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PushNotifyPayload {
  title: string;
  body: string;
  tag: string;
}

/** The notification events a publisher can announce (Wave S #15).
 * Mirrors LivePushService's LiveNotifyEvent kinds on the client. */
export type PushNotifyKind = 'start' | 'wicket' | 'result';

/** Languages a subscription can request (Wave S #15). Mirrors the
 * app's Language type ('en' | 'bn'). */
export type PushLang = 'en' | 'bn';

/**
 * The data a kind-mode request carries for the server templates.
 * Everything is data the publisher's snapshot already holds —
 * names and lines pass through as text; the templates own the
 * framing words and (for Bengali) the digits.
 */
export interface PushNotifyParams {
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

export interface ValidPushNotify {
  matchId: string;
  topic: string;
  /** Legacy caller-supplied payload; null in kind mode. */
  payload: PushNotifyPayload | null;
  /** Template kind; null in legacy mode. */
  kind: PushNotifyKind | null;
  /** Template params; null in legacy mode. */
  params: PushNotifyParams | null;
}

export type PushNotifyValidation =
  | { ok: true; value: ValidPushNotify }
  | { ok: false; error: string };

const BASE64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;
/** A live document counts as fresh for this long after its last
 * publish (the scorer publishes at least every few seconds while
 * live; five minutes absorbs clock skew and innings breaks). */
const LIVE_MATCH_FRESH_MS = 5 * 60 * 1000;
/** Team topics are `team:<name>`; the name bound mirrors the
 * client builders and the old single-send validation. */
const MAX_TEAM_TOPIC_NAME_LENGTH = 90;
/** Fan-out list cap: at most this many subscription documents are
 * read per event (paged through the REST list endpoint). Beyond
 * the cap the oldest pages win — a documented bound, far above
 * any realistic subscriber count for this app. */
const MAX_SUBSCRIPTION_DOCS = 1000;
const SUBSCRIPTIONS_PAGE_SIZE = 300;
/** Deliveries per parallel chunk (Bug Hunt 5 A5-8: the old batch
 * handler sent strictly sequentially, so one slow push service
 * could hold an invocation until the platform killed it and the
 * tail of the fan-out silently vanished). */
const FANOUT_CHUNK_SIZE = 10;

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
function isValidNotifyTopic(topic: unknown, matchId: string): topic is string {
  if (typeof topic !== 'string' || topic.length === 0 || topic.length > 128) return false;
  if (topic === `match:${matchId}`) return true;
  if (topic.startsWith('team:')) {
    const name = topic.slice('team:'.length);
    return name.length >= 1 && name.length <= MAX_TEAM_TOPIC_NAME_LENGTH;
  }
  return false;
}

function optionalBoundedString(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return boundedString(value, max) ? value : undefined;
}

function isValidScoreNumber(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100_000
  );
}

/**
 * Validate the params of a kind-mode request. Each kind names the
 * fields its template cannot render without; optional fields that
 * arrive malformed fail the whole request rather than rendering
 * half a notification.
 */
function validatePushNotifyParams(
  kind: unknown,
  params: unknown,
): { ok: true; kind: PushNotifyKind; params: PushNotifyParams } | { ok: false; error: string } {
  if (kind !== 'start' && kind !== 'wicket' && kind !== 'result') {
    return { ok: false, error: 'bad-kind' };
  }
  if (!isRecord(params)) return { ok: false, error: 'bad-params' };
  const name = (v: unknown) => optionalBoundedString(v, MAX_TEAM_TOPIC_NAME_LENGTH);
  const line = (v: unknown) => optionalBoundedString(v, 300);
  const out: PushNotifyParams = {
    teamA: name(params.teamA),
    teamB: name(params.teamB),
    tournamentName: optionalBoundedString(params.tournamentName, 120),
    venue: optionalBoundedString(params.venue, 120),
    statusLine: line(params.statusLine),
    battingTeam: name(params.battingTeam),
    dismissal: line(params.dismissal),
    resultText: line(params.resultText),
  };
  // A field that was PRESENT but malformed must not silently drop:
  // optionalBoundedString maps both "absent" and "invalid" to
  // undefined, so re-check the raw values that came in non-empty.
  for (const key of Object.keys(out) as (keyof PushNotifyParams)[]) {
    const raw = params[key];
    if (raw !== undefined && raw !== null && raw !== '' && out[key] === undefined) {
      return { ok: false, error: 'bad-params' };
    }
  }
  if (params.runs !== undefined) {
    if (!isValidScoreNumber(params.runs)) return { ok: false, error: 'bad-params' };
    out.runs = params.runs;
  }
  if (params.wickets !== undefined) {
    if (!isValidScoreNumber(params.wickets)) return { ok: false, error: 'bad-params' };
    out.wickets = params.wickets;
  }
  if (kind === 'start' && (!out.teamA || !out.teamB)) {
    return { ok: false, error: 'bad-params' };
  }
  if (kind === 'result' && (!out.teamA || !out.teamB)) {
    return { ok: false, error: 'bad-params' };
  }
  if (kind === 'wicket' && (!out.battingTeam || out.runs === undefined || out.wickets === undefined)) {
    return { ok: false, error: 'bad-params' };
  }
  return { ok: true, kind, params: out };
}

/**
 * Strict validation of the notify request body. Two shapes are
 * accepted (Wave S #15): the preferred kind mode
 * { matchId, topic, kind, params }, rendered server-side per
 * recipient language, and the legacy { matchId, topic, payload }
 * mode, delivered as-is — kept so a publisher client that predates
 * kind mode does not lose push entirely.
 */
export function validatePushNotifyBody(body: unknown): PushNotifyValidation {
  if (!isRecord(body)) return { ok: false, error: 'body-not-object' };
  if (!isValidMatchId(body.matchId)) return { ok: false, error: 'bad-match-id' };
  if (!isValidNotifyTopic(body.topic, body.matchId)) return { ok: false, error: 'bad-topic' };
  if (body.kind !== undefined) {
    const checked = validatePushNotifyParams(body.kind, body.params);
    if (!checked.ok) return { ok: false, error: checked.error };
    return {
      ok: true,
      value: {
        matchId: body.matchId,
        topic: body.topic,
        payload: null,
        kind: checked.kind,
        params: checked.params,
      },
    };
  }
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
      kind: null,
      params: null,
    },
  };
}

// ---------------------------------------------------------------------------
// Server-side notification templates (Wave S #15)
// ---------------------------------------------------------------------------

/**
 * Render one notification for one recipient language. The English
 * templates reproduce the pre-Wave-S client builders
 * (buildMatchStartPayload / buildWicketPayload / buildResultPayload
 * in LivePushService) verbatim, so an English recipient sees no
 * change; the Bengali templates translate the framing words and
 * convert digits via the commentary engine's toBnDigits (names and
 * data lines pass through — they are the publisher's data, not
 * framing). The tag is derived here from kind + matchId, exactly
 * the tags the client builders used to mint.
 */
export function renderPushNotification(
  kind: PushNotifyKind,
  params: PushNotifyParams,
  lang: PushLang,
  matchId: string,
): PushNotifyPayload {
  const tag = `live-${kind}-${matchId}`;
  const where = [params.tournamentName, params.venue].filter(Boolean).join(' · ');
  if (lang === 'bn') {
    if (kind === 'start') {
      return {
        title: `🔴 লাইভ: ${params.teamA ?? ''} বনাম ${params.teamB ?? ''}`,
        body: toBnDigits(where || params.statusLine || 'ম্যাচ শুরু হয়েছে'),
        tag,
      };
    }
    if (kind === 'wicket') {
      const score = `${params.battingTeam ?? ''} ${toBnDigits(params.runs ?? 0)}/${toBnDigits(params.wickets ?? 0)}`;
      return {
        title: 'উইকেট',
        body: params.dismissal ? `${score} — ${toBnDigits(params.dismissal)}` : score,
        tag,
      };
    }
    return {
      title: `${params.teamA ?? ''} বনাম ${params.teamB ?? ''}`,
      body: toBnDigits(params.resultText ?? params.statusLine ?? ''),
      tag,
    };
  }
  if (kind === 'start') {
    return {
      title: `🔴 LIVE: ${params.teamA ?? ''} vs ${params.teamB ?? ''}`,
      body: where || params.statusLine || '',
      tag,
    };
  }
  if (kind === 'wicket') {
    const score = `${params.battingTeam ?? ''} ${params.runs ?? 0}/${params.wickets ?? 0}`;
    return {
      title: 'WICKET',
      body: params.dismissal ? `${score} — ${params.dismissal}` : score,
      tag,
    };
  }
  return {
    title: `${params.teamA ?? ''} vs ${params.teamB ?? ''}`,
    body: params.resultText ?? params.statusLine ?? '',
    tag,
  };
}

// ---------------------------------------------------------------------------
// Subscription material validation + decryption of `enc`
// ---------------------------------------------------------------------------

/** The bounds decrypted material must satisfy before it is handed
 * to web-push (the same bounds the old request validation used). */
function toPushSendSubscription(material: unknown): PushSendSubscription | null {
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
function createEncDecryptor(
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
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  },
) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

/** The two facts the notify flow needs from a live document:
 * when it was last published (freshness gate) and who owns the
 * broadcast (the authorization anchor, Wave S #5). */
export interface LiveDocState {
  updatedAtMs: number;
  ownerUid: string | null;
}

/** Parse a Firestore REST live_matches document → its state. */
export function parseLiveDocState(json: unknown): LiveDocState | null {
  const updatedAtMs = parseLiveDocUpdatedAtMs(json);
  if (updatedAtMs == null) return null;
  let ownerUid: string | null = null;
  if (isRecord(json) && isRecord(json.fields)) {
    const field = json.fields.ownerUid;
    if (isRecord(field) && typeof field.stringValue === 'string' && field.stringValue) {
      ownerUid = field.stringValue;
    }
  }
  return { updatedAtMs, ownerUid };
}

/** Fetch live_matches/{matchId} once (public read) → its state. */
async function fetchLiveDocState(
  matchId: string,
  firebase: { apiKey: string; projectId: string },
  fetcher: RestFetcher,
): Promise<LiveDocState | null> {
  if (!firebase.apiKey || !firebase.projectId) return null;
  try {
    const res = await fetcher(firestoreLiveDocUrl(firebase.projectId, firebase.apiKey, matchId));
    if (!res.ok) return null;
    return parseLiveDocState(await res.json());
  } catch {
    return null;
  }
}

/**
 * True only when live_matches/{matchId} exists and its last
 * publish is within LIVE_MATCH_FRESH_MS. A future timestamp (a
 * fast-clock scorer device) is clamped to now, the same D-M1
 * treatment the watch service applies — fresh, never "fresh
 * forever".
 */
async function checkLiveMatchFresh(
  matchId: string,
  firebase: { apiKey: string; projectId: string },
  fetcher: RestFetcher,
  now: number,
): Promise<boolean> {
  const state = await fetchLiveDocState(matchId, firebase, fetcher);
  if (!state) return false;
  return now - Math.min(state.updatedAtMs, now) <= LIVE_MATCH_FRESH_MS;
}

/** Freshness of an already-fetched live document state. */
function isLiveDocFresh(state: LiveDocState, now: number): boolean {
  return now - Math.min(state.updatedAtMs, now) <= LIVE_MATCH_FRESH_MS;
}

// ---------------------------------------------------------------------------
// Caller authentication + authorization (Wave S #5)
// ---------------------------------------------------------------------------

/**
 * Verify a Firebase ID token WITHOUT firebase-admin: the
 * identitytoolkit accounts:lookup endpoint, keyed by the app's
 * public-by-design web API key (the same key the client config
 * ships — it identifies the project, it is not a secret), returns
 * the token's user record. Any failure — malformed token, expired
 * token, network — yields null, and the caller answers 401.
 */
export async function verifyFirebaseIdToken(
  idToken: string,
  firebase: { apiKey: string; projectId: string },
  fetcher: RestFetcher,
): Promise<string | null> {
  if (!idToken || !firebase.apiKey) return null;
  try {
    const res = await fetcher(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebase.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      },
    );
    if (!res.ok) return null;
    const json: unknown = await res.json();
    if (!isRecord(json) || !Array.isArray(json.users) || json.users.length === 0) return null;
    const user: unknown = json.users[0];
    if (!isRecord(user)) return null;
    return typeof user.localId === 'string' && user.localId ? user.localId : null;
  } catch {
    return null;
  }
}

/** Firestore REST URL for a match's sharing state subdocument
 * (Wave R2 layout: matches/{matchId}/sharing/state). */
function firestoreSharingStateUrl(
  projectId: string,
  apiKey: string,
  matchId: string,
): string {
  return (
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
    `/databases/(default)/documents/matches/${encodeURIComponent(matchId)}/sharing/state` +
    `?key=${encodeURIComponent(apiKey)}`
  );
}

/**
 * The uid currently holding the scoring claim for a match, read
 * from its sharing state WITH THE CALLER'S ID TOKEN attached —
 * the Wave R2 rules admit that read to the owner and listed
 * scorers only, so a token that cannot read the state (or a state
 * that does not exist) yields null and the caller answers 403.
 */
async function fetchSharingClaimHolderUid(
  matchId: string,
  firebase: { apiKey: string; projectId: string },
  fetcher: RestFetcher,
  idToken: string,
): Promise<string | null> {
  if (!firebase.apiKey || !firebase.projectId || !idToken) return null;
  try {
    const res = await fetcher(
      firestoreSharingStateUrl(firebase.projectId, firebase.apiKey, matchId),
      { headers: { Authorization: `Bearer ${idToken}` } },
    );
    if (!res.ok) return null;
    const json: unknown = await res.json();
    if (!isRecord(json) || !isRecord(json.fields)) return null;
    const field = json.fields.activeScorerUid;
    if (isRecord(field) && typeof field.stringValue === 'string' && field.stringValue) {
      return field.stringValue;
    }
    return null;
  } catch {
    return null;
  }
}

export interface SubscriptionDoc {
  id: string;
  topics: string[];
  enc: string;
  /** Recipient language (Wave S #15); 'en' when the document
   * predates the field or carries anything unrecognised. */
  lang: PushLang;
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
    const langField = raw.fields.lang;
    const lang: PushLang =
      isRecord(langField) && langField.stringValue === 'bn' ? 'bn' : 'en';
    docs.push({ id, topics, enc, lang });
  }
  return {
    docs,
    nextPageToken: typeof json.nextPageToken === 'string' ? json.nextPageToken : null,
  };
}

/** Page through the whole collection, up to MAX_SUBSCRIPTION_DOCS. */
async function listPushSubscriptions(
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
  /** The caller's Firebase ID token (Authorization: Bearer),
   * extracted by the route (Wave S #5). Absent → 401. */
  idToken?: string | null;
  /** Verify an ID token → uid; injectable for tests. Defaults to
   * verifyFirebaseIdToken (identitytoolkit accounts:lookup). */
  verifyIdToken?: (idToken: string) => Promise<string | null>;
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
 * The whole notify flow: validate → configured? → caller
 * authenticated? (Wave S #5) → match really live? → caller
 * authorized for THIS match (live owner, or the claim-holding
 * scorer via the sharing state)? → list → filter by topic →
 * decrypt + deliver with bounded parallelism, rendering the
 * notification per recipient language in kind mode (Wave S #15)
 * → delete the documents the push service says are gone. The
 * response carries COUNTS ONLY ({ sent, gone, skipped }) —
 * endpoints never leave the server.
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

  const { matchId, topic, payload, kind, params } = validation.value;

  // Wave S #5: the caller must be a signed-in user. The token is
  // verified server-side (identitytoolkit lookup by default); any
  // failure is a flat 401 — the route reveals nothing about why.
  const idToken = deps.idToken ?? null;
  if (!idToken) return { status: 401, body: { error: 'unauthorized' } };
  const verify =
    deps.verifyIdToken ??
    ((token: string) => verifyFirebaseIdToken(token, deps.firebase, deps.fetcher));
  const uid = await verify(idToken);
  if (!uid) return { status: 401, body: { error: 'unauthorized' } };

  const liveState = await fetchLiveDocState(matchId, deps.firebase, deps.fetcher);
  if (!liveState || !isLiveDocFresh(liveState, deps.now)) {
    return { status: 422, body: { error: 'match-not-live' } };
  }

  // Authorization: the broadcast's owner may always announce.
  // Anyone else must be the scorer CURRENTLY HOLDING THE CLAIM
  // for this match (the same identity the live-publish rules
  // accept), proven by reading the sharing state with the
  // caller's own token.
  if (uid !== liveState.ownerUid) {
    const claimHolder = await fetchSharingClaimHolderUid(
      matchId,
      deps.firebase,
      deps.fetcher,
      idToken,
    );
    if (claimHolder !== uid) return { status: 403, body: { error: 'forbidden' } };
  }

  let docs: SubscriptionDoc[];
  try {
    docs = await listPushSubscriptions(deps.firebase, deps.fetcher);
  } catch {
    return { status: 502, body: { error: 'fan-out-unavailable' } };
  }

  const decrypt = deps.decryptor ?? createEncDecryptor(deps.wrapPrivateKey);
  // The click-through URL is built HERE from the matchId — the
  // request payload carries no URL at all (Bug Hunt 5 A5-7).
  // Kind mode renders per recipient language (cached per lang);
  // legacy mode delivers the caller's payload as-is to everyone.
  const payloadJsonByLang = new Map<PushLang, string>();
  const payloadJsonFor = (lang: PushLang): string => {
    if (kind && params) {
      let json = payloadJsonByLang.get(lang);
      if (!json) {
        json = JSON.stringify({
          ...renderPushNotification(kind, params, lang, matchId),
          url: `/live/${matchId}`,
        });
        payloadJsonByLang.set(lang, json);
      }
      return json;
    }
    return JSON.stringify({ ...(payload as PushNotifyPayload), url: `/live/${matchId}` });
  };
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
          await deps.sender(subscription, payloadJsonFor(target.lang));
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
