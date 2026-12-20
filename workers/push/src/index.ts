/**
 * cricprobd-push — Cloudflare Worker twin of POST /api/push/send
 * (the Vercel route in src/app/api/push/send/route.ts).
 *
 * The whole notify flow lives in the shared, platform-free core
 * (src/infrastructure/live/pushSendCore.ts): validation, Firebase
 * ID-token auth, live-match + team-topic authorization, fan-out,
 * gone-subscription cleanup. This file is only the platform
 * shell — request parsing, CORS, the per-IP rate limit, env
 * bindings — plus the WebCrypto decryptor/sender from
 * ./webpush.ts, mirroring the Node route's wiring exactly so
 * both deployments answer identically.
 *
 * Bindings (wrangler secret put — see ../README.md; values never
 * live in the repo): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY,
 * VAPID_SUBJECT, PUSH_WRAP_PRIVATE_KEY, FIREBASE_API_KEY,
 * FIREBASE_PROJECT_ID. Any of the push secrets absent → the core
 * answers 503 push-not-configured and clients degrade off,
 * exactly as on Vercel.
 */

import {
  handlePushNotify,
  type PushSendDeps,
} from '../../../src/infrastructure/live/pushSendCore';
import { handleBackupRequest, type KVNamespace } from './backup';
import {
  createWebCryptoEncDecryptor,
  createWorkerPushSender,
} from './webpush';

export interface Env {
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  PUSH_WRAP_PRIVATE_KEY?: string;
  FIREBASE_API_KEY?: string;
  FIREBASE_PROJECT_ID?: string;
  /** Workers KV namespace for per-user backup JSON (see ./backup.ts). */
  BACKUPS?: KVNamespace;
}

/** Origins allowed to call this Worker from a browser: the
 * Cloudflare Pages deployment and the Vercel deployment (the
 * scorer's client POSTs here cross-origin once it is pointed at
 * the Worker). */
const ALLOWED_ORIGINS = new Set([
  'https://cricprobd.pages.dev',
  'https://cricket-theta-snowy.vercel.app',
]);

function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('origin');
  if (!origin || !ALLOWED_ORIGINS.has(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, PUT, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    Vary: 'Origin',
  };
}

/** A notify request is a few hundred bytes; 16 KB bounds it with
 * generous headroom (same cap as the Node route). */
const MAX_BODY_BYTES = 16 * 1024;

/** Per-IP guard, counted per POST: 120/min/IP, same numbers as
 * the Node route. NOTE: the Map lives in one Worker isolate, so
 * the limit is approximate — each isolate (per colo, recycled
 * freely) counts separately and the effective ceiling is higher.
 * That is acceptable for a secondary guard: every request is
 * additionally gated on a verified Firebase ID token and a
 * really-live match inside the core. */
const RATE_LIMIT_MAX_REQUESTS = 120;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const requestLogByIp = new Map<string, number[]>();

function rateLimited(ip: string, now: number): boolean {
  const log = (requestLogByIp.get(ip) ?? []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
  log.push(now);
  requestLogByIp.set(ip, log);
  return log.length > RATE_LIMIT_MAX_REQUESTS;
}

/** Decryptor cached per wrap key so the imported RSA CryptoKey
 * survives across requests within an isolate. */
let cachedDecryptor: {
  wrapKey: string;
  decryptor: ReturnType<typeof createWebCryptoEncDecryptor>;
} | null = null;

function decryptorFor(wrapPrivateKey: string) {
  if (cachedDecryptor?.wrapKey !== wrapPrivateKey) {
    cachedDecryptor = {
      wrapKey: wrapPrivateKey,
      decryptor: createWebCryptoEncDecryptor(wrapPrivateKey),
    };
  }
  return cachedDecryptor.decryptor;
}

function jsonResponse(
  request: Request,
  status: number,
  body: Record<string, unknown>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders(request) },
  });
}

export async function handlePushRequest(request: Request, env: Env): Promise<Response> {
  // Health probe (2026-12-20 hardening): before the method check
  // so uptime monitors get a plain 200 without touching push.
  if (request.method === 'GET' && new URL(request.url).pathname === '/health') {
    return jsonResponse(request, 200, { ok: true });
  }
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }
  // KV backup routes (PUT/GET /backup) share this Worker's
  // origin allowlist + Firebase auth; null = not a backup path.
  const backupResponse = await handleBackupRequest(
    request,
    env,
    (status, body) => jsonResponse(request, status, body),
    corsHeaders(request),
  );
  if (backupResponse) return backupResponse;
  if (request.method !== 'POST') {
    return jsonResponse(request, 405, { error: 'method-not-allowed' });
  }

  const now = Date.now();
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  if (rateLimited(ip, now)) {
    return jsonResponse(request, 429, { error: 'rate-limited' });
  }

  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) {
      return jsonResponse(request, 413, { error: 'body-too-large' });
    }
    body = JSON.parse(text) as unknown;
  } catch {
    return jsonResponse(request, 400, { error: 'bad-json' });
  }

  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  const subject = env.VAPID_SUBJECT?.trim() || new URL(request.url).origin;
  const vapid =
    publicKey && privateKey ? { subject, publicKey, privateKey } : null;
  const wrapPrivateKey = env.PUSH_WRAP_PRIVATE_KEY?.trim() || null;

  const authHeader = request.headers.get('authorization') ?? '';
  const idToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice('bearer '.length).trim() || null
    : null;

  const deps: PushSendDeps = {
    vapid,
    wrapPrivateKey,
    // Absent wrap key → no decryptor → the core answers 503
    // push-not-configured, exactly as on Vercel.
    decryptor: wrapPrivateKey ? decryptorFor(wrapPrivateKey) : undefined,
    firebase: {
      apiKey: env.FIREBASE_API_KEY?.trim() ?? '',
      projectId: env.FIREBASE_PROJECT_ID?.trim() ?? '',
    },
    now,
    idToken,
    fetcher: async (url, init) => {
      const res = await fetch(url, {
        method: init?.method ?? 'GET',
        headers: init?.headers,
        body: init?.body,
      });
      return { ok: res.ok, json: () => res.json().catch(() => ({})) as Promise<unknown> };
    },
    sender: vapid
      ? createWorkerPushSender(vapid)
      : async () => {
          throw new Error('push-not-configured');
        },
  };

  try {
    const result = await handlePushNotify(body, deps);
    return jsonResponse(request, result.status, result.body);
  } catch {
    return jsonResponse(request, 500, { error: 'internal' });
  }
}

const worker = {
  fetch: (request: Request, env: Env): Promise<Response> =>
    handlePushRequest(request, env),
};

export default worker;
