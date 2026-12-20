/**
 * POST /api/push/send — Web Push fan-out for Live Spectating
 * (Live improvement programme Phase 5, 2026-12-01; redesigned by
 * Bug Hunt 5 fix wave P, 2026-12-03).
 *
 * The scorer's client POSTs ONE small request per notification
 * event — { matchId, topic, kind, params } — and this route does the
 * fan-out itself (see pushSendCore): it confirms the match is
 * really live right now (public Firestore REST read), reads the
 * push_subscriptions documents (topics + encrypted endpoint
 * material), decrypts them with PUSH_WRAP_PRIVATE_KEY, and
 * delivers via `web-push`. The pre-redesign shape — the client
 * reading everyone's endpoints and POSTing them here — let any
 * signed-in user harvest every subscriber's push capability
 * (Bug Hunt 5 D5-1, HIGH), so it is gone entirely: this route
 * accepts no subscription material from callers.
 *
 * Environment: NEXT_PUBLIC_VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY /
 * VAPID_SUBJECT for delivery, PUSH_WRAP_PRIVATE_KEY (PKCS8,
 * base64) for decryption. When any are absent the route answers
 * 503 and every client treats push as unconfigured — the feature
 * degrades off, never broken.
 *
 * Wave S (2026-12-05, audit #5): the caller must send
 * `Authorization: Bearer <Firebase ID token>`; the core verifies
 * it (identitytoolkit accounts:lookup, keyed by the app's public
 * web API key from getFirebaseConfig — the same public-by-design
 * value the client config uses) and authorizes the uid against
 * the live document's owner / the match's claim-holding scorer.
 * The per-IP limit below is now the secondary guard.
 *
 * Server-only by construction: the Capacitor shell build moves
 * src/app/api aside before exporting, so this route exists only
 * in the production server build.
 */

import { NextRequest, NextResponse } from 'next/server';
import webpush from 'web-push';
import { getFirebaseConfig } from '@/infrastructure/auth/firebase-config';
import { handlePushNotify, type PushSendDeps } from '@/infrastructure/live/pushSendCore';
import { createNodeEncDecryptor } from '@/infrastructure/live/pushDecryptNode';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** A notify request is a few hundred bytes (ids + topic + a
 * bounded payload); 16 KB bounds it with generous headroom. */
const MAX_BODY_BYTES = 16 * 1024;

/** Per-IP guard, counted per POST: an honest scorer needs one
 * POST per event topic — a handful per match even for the start
 * announcement — so 120/min/IP is far above honest use while
 * still bounding abuse of the endpoint (each request is
 * additionally gated on a fresh live match). */
const RATE_LIMIT_MAX_REQUESTS = 120;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const requestLogByIp = new Map<string, number[]>();

function clientIp(req: NextRequest): string {
  // Same treatment as the PDF route (bug hunt P-4): the first
  // x-forwarded-for entry is client-controlled; prefer Vercel's
  // own header, else the LAST XFF entry.
  const vercelForwardedFor = req.headers.get('x-vercel-forwarded-for');
  if (vercelForwardedFor) return vercelForwardedFor.split(',')[0].trim();
  const forwardedFor = req.headers.get('x-forwarded-for');
  if (forwardedFor) {
    const entries = forwardedFor.split(',').map((entry) => entry.trim()).filter(Boolean);
    if (entries.length > 0) return entries[entries.length - 1];
  }
  return req.headers.get('x-real-ip') ?? 'unknown';
}

function rateLimited(ip: string, now: number): boolean {
  const log = (requestLogByIp.get(ip) ?? []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
  log.push(now);
  requestLogByIp.set(ip, log);
  return log.length > RATE_LIMIT_MAX_REQUESTS;
}

export async function POST(req: NextRequest) {
  const now = Date.now();
  if (rateLimited(clientIp(req), now)) {
    return NextResponse.json({ error: 'rate-limited' }, { status: 429 });
  }

  let body: unknown;
  try {
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) {
      return NextResponse.json({ error: 'body-too-large' }, { status: 413 });
    }
    body = JSON.parse(text) as unknown;
  } catch {
    return NextResponse.json({ error: 'bad-json' }, { status: 400 });
  }

  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim() || new URL(req.url).origin;
  const vapid =
    publicKey && privateKey ? { subject, publicKey, privateKey } : null;
  const wrapPrivateKey = process.env.PUSH_WRAP_PRIVATE_KEY?.trim() || null;

  const { apiKey, projectId } = getFirebaseConfig();
  const authHeader = req.headers.get('authorization') ?? '';
  const idToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice('bearer '.length).trim() || null
    : null;
  const deps: PushSendDeps = {
    vapid,
    wrapPrivateKey,
    // Platform decryptor (node:crypto); absent wrap key → no
    // decryptor → the core answers 503 push-not-configured,
    // exactly as before the core went platform-free.
    decryptor: wrapPrivateKey ? createNodeEncDecryptor(wrapPrivateKey) : undefined,
    firebase: { apiKey, projectId },
    now,
    idToken,
    fetcher: async (url, init) => {
      const res = await fetch(url, {
        cache: 'no-store',
        method: init?.method ?? 'GET',
        headers: init?.headers,
        body: init?.body,
      });
      return { ok: res.ok, json: () => res.json().catch(() => ({})) as Promise<unknown> };
    },
    sender: async (subscription, payloadJson) => {
      if (!vapid) throw new Error('push-not-configured');
      webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
      await webpush.sendNotification(subscription, payloadJson, { TTL: 300 });
    },
  };

  try {
    const result = await handlePushNotify(body, deps);
    return NextResponse.json(result.body, { status: result.status });
  } catch {
    return NextResponse.json({ error: 'internal' }, { status: 500 });
  }
}
