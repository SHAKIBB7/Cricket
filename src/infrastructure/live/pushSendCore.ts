/**
 * pushSendCore — the testable core of POST /api/push/send (Live
 * improvement programme Phase 5, 2026-12-01).
 *
 * The route is the one server-side piece of the push feature, and
 * it must never become an open relay: anyone can POST to it, so it
 * (1) strictly validates the body shape and bounds, (2) only
 * accepts notification URLs under our own /live/ paths (the
 * absolute URL is constructed server-side from the request
 * origin), and (3) verifies — through the public Firestore REST
 * API — that the named match document exists and was published
 * within the last few minutes. A send is therefore only possible
 * for a real, currently-live broadcast, which is exactly the set
 * of notifications the product sends.
 *
 * Everything external (VAPID config, the Firestore fetch, the
 * web-push sender) is injected, so the whole flow is unit-tested
 * without network or a push service.
 *
 * Two request shapes share this core: the original single send
 * ({ subscription, payload, matchId }) and a batch
 * ({ requests: [{ subscription, payload }…], matchId }) added by
 * Bug Hunt 4 (A-F6) so a large fan-out fits in a handful of POSTs
 * instead of one POST per subscriber.
 */

import { firestoreLiveDocUrl } from './liveOgCard';

export interface PushSendSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PushSendPayload {
  title: string;
  body: string;
  /** App-relative path; must start with /live/. */
  url: string;
  tag: string;
}

export interface ValidPushSend {
  subscription: PushSendSubscription;
  payload: PushSendPayload;
  matchId: string;
}

/** One validated send inside a batch request (no matchId — the
 * batch envelope carries a single matchId for all its items). */
export interface ValidPushSendItem {
  subscription: PushSendSubscription;
  payload: PushSendPayload;
}

export type PushSendValidation = { ok: true; value: ValidPushSend } | { ok: false; error: string };
export type PushSendItemValidation =
  | { ok: true; value: ValidPushSendItem }
  | { ok: false; error: string };

const BASE64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;
/** A live document counts as fresh for this long after its last
 * publish (the scorer publishes at least every few seconds while
 * live; five minutes absorbs clock skew and innings breaks). */
export const LIVE_MATCH_FRESH_MS = 5 * 60 * 1000;
/** Items per batch request (Bug Hunt 4 A-F6) — the client chunks
 * its fan-out to this size; mirrors SEND_BATCH_SIZE in
 * LivePushService. */
export const MAX_PUSH_BATCH_SIZE = 50;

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
 * Validate the { subscription, payload } pair shared by the
 * single-send body and each batch item. Bounds mirror the client
 * builders (and leave headroom for the server's own URL
 * absolutisation, which happens after validation on the relative
 * path).
 */
export function validatePushSendItem(body: unknown): PushSendItemValidation {
  if (!isRecord(body)) return { ok: false, error: 'bad-request' };

  if (!isRecord(body.subscription)) return { ok: false, error: 'bad-subscription' };
  const { endpoint } = body.subscription;
  if (
    typeof endpoint !== 'string' ||
    endpoint.length > 1000 ||
    !endpoint.startsWith('https://')
  ) {
    return { ok: false, error: 'bad-endpoint' };
  }
  try {
    new URL(endpoint);
  } catch {
    return { ok: false, error: 'bad-endpoint' };
  }
  if (!isRecord(body.subscription.keys)) return { ok: false, error: 'bad-keys' };
  const { p256dh, auth } = body.subscription.keys;
  if (
    typeof p256dh !== 'string' ||
    p256dh.length < 40 ||
    p256dh.length > 200 ||
    !BASE64URL_RE.test(p256dh)
  ) {
    return { ok: false, error: 'bad-keys' };
  }
  if (typeof auth !== 'string' || auth.length < 12 || auth.length > 100 || !BASE64URL_RE.test(auth)) {
    return { ok: false, error: 'bad-keys' };
  }

  if (!isRecord(body.payload)) return { ok: false, error: 'bad-payload' };
  const { title, body: payloadBody, url, tag } = body.payload;
  if (!boundedString(title, 80)) return { ok: false, error: 'bad-title' };
  if (!boundedString(payloadBody, 160)) return { ok: false, error: 'bad-body' };
  if (
    typeof url !== 'string' ||
    url.length > 200 ||
    !url.startsWith('/live/') ||
    url.startsWith('//') ||
    url.includes('\\') ||
    /[\s]/.test(url)
  ) {
    return { ok: false, error: 'bad-url' };
  }
  if (tag !== undefined && (typeof tag !== 'string' || tag.length > 64)) {
    return { ok: false, error: 'bad-tag' };
  }

  return {
    ok: true,
    value: {
      subscription: { endpoint, keys: { p256dh, auth } },
      payload: { title, body: payloadBody, url, tag: typeof tag === 'string' ? tag : '' },
    },
  };
}

/** Strict validation of the single-send body. */
export function validatePushSendBody(body: unknown): PushSendValidation {
  if (!isRecord(body)) return { ok: false, error: 'body-not-object' };
  if (!isValidMatchId(body.matchId)) return { ok: false, error: 'bad-match-id' };
  const item = validatePushSendItem(body);
  if (!item.ok) return item;
  return { ok: true, value: { ...item.value, matchId: body.matchId } };
}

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

/** The web-push delivery call, injected so tests can observe it. */
export type PushSender = (
  subscription: PushSendSubscription,
  payloadJson: string,
) => Promise<void>;

export interface PushSendDeps {
  vapid: { subject: string; publicKey: string; privateKey: string } | null;
  firebase: { apiKey: string; projectId: string };
  fetcher: RestFetcher;
  sender: PushSender;
  /** This deployment's own origin (https://…), for absolutising
   * the notification URL server-side. */
  origin: string;
  now: number;
}

export interface PushSendResult {
  status: number;
  body: Record<string, unknown>;
}

/** Deliver one validated send. A 404/410 from the push service
 * maps to our own 410 so the calling client deletes the stale
 * subscription documents. */
async function deliverPushSend(
  item: ValidPushSendItem,
  deps: PushSendDeps,
): Promise<PushSendResult> {
  const absoluteUrl = new URL(item.payload.url, deps.origin).toString();
  const payloadJson = JSON.stringify({ ...item.payload, url: absoluteUrl });
  try {
    await deps.sender(item.subscription, payloadJson);
    return { status: 200, body: { ok: true } };
  } catch (error) {
    const statusCode = (error as { statusCode?: unknown } | null)?.statusCode;
    if (statusCode === 404 || statusCode === 410) {
      return { status: 410, body: { error: 'subscription-gone' } };
    }
    return { status: 502, body: { error: 'push-send-failed' } };
  }
}

/**
 * The whole single-send flow: validate → configured? → match
 * really live? → deliver.
 */
export async function handlePushSend(body: unknown, deps: PushSendDeps): Promise<PushSendResult> {
  const validation = validatePushSendBody(body);
  if (!validation.ok) return { status: 400, body: { error: validation.error } };
  if (!deps.vapid) return { status: 503, body: { error: 'push-not-configured' } };

  const fresh = await checkLiveMatchFresh(
    validation.value.matchId,
    deps.firebase,
    deps.fetcher,
    deps.now,
  );
  if (!fresh) return { status: 422, body: { error: 'match-not-live' } };

  return deliverPushSend(validation.value, deps);
}

/**
 * The batch flow (Bug Hunt 4 A-F6): one POST carries up to
 * MAX_PUSH_BATCH_SIZE sends for ONE match — a single freshness
 * check covers them all — and the response reports a per-item
 * result ({ status, error? }) aligned by index with the request
 * items, so the client can clean up exactly the subscriptions the
 * push service marked gone (410). Envelope problems (bad matchId,
 * missing/oversized items array) fail the whole request with the
 * same status vocabulary as the single-send flow; item problems
 * fail only that item.
 */
export async function handlePushSendBatch(
  body: unknown,
  deps: PushSendDeps,
): Promise<PushSendResult> {
  if (!isRecord(body)) return { status: 400, body: { error: 'body-not-object' } };
  if (!isValidMatchId(body.matchId)) return { status: 400, body: { error: 'bad-match-id' } };
  if (
    !Array.isArray(body.requests) ||
    body.requests.length === 0 ||
    body.requests.length > MAX_PUSH_BATCH_SIZE
  ) {
    return { status: 400, body: { error: 'bad-requests' } };
  }
  if (!deps.vapid) return { status: 503, body: { error: 'push-not-configured' } };

  const fresh = await checkLiveMatchFresh(body.matchId, deps.firebase, deps.fetcher, deps.now);
  if (!fresh) return { status: 422, body: { error: 'match-not-live' } };

  const results: Record<string, unknown>[] = [];
  for (const rawItem of body.requests as unknown[]) {
    const item = validatePushSendItem(rawItem);
    if (!item.ok) {
      results.push({ status: 400, error: item.error });
      continue;
    }
    const result = await deliverPushSend(item.value, deps);
    const entry: Record<string, unknown> = { status: result.status };
    if (typeof result.body.error === 'string') entry.error = result.body.error;
    results.push(entry);
  }
  return { status: 200, body: { results } };
}
