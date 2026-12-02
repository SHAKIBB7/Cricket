/**
 * POST /api/push/send — Web Push delivery for Live Spectating
 * (Live improvement programme Phase 5, 2026-12-01).
 *
 * The scorer's client fans out here in batches of up to 50
 * subscribers per POST (Bug Hunt 4 A-F6 — the original
 * one-request-per-subscriber fan-out silently lost every
 * subscriber past this route's per-IP request limit); the
 * single-send shape is still accepted unchanged. This route
 * validates the request, confirms the match is really live right
 * now (public Firestore REST read — see pushSendCore), and
 * delivers the encrypted push via `web-push` with the VAPID keys
 * from the environment. It is deliberately defensive like the PDF
 * route: a body size cap, a per-IP rate limit, and generic
 * client-facing errors.
 *
 * Environment: NEXT_PUBLIC_VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY /
 * VAPID_SUBJECT. When they are absent the route answers 503 and
 * every client treats push as unconfigured — the feature degrades
 * off, never broken.
 *
 * Server-only by construction: the Capacitor shell build moves
 * src/app/api aside before exporting, so this route exists only
 * in the production server build.
 */

import { NextRequest, NextResponse } from 'next/server';
import webpush from 'web-push';
import { getFirebaseConfig } from '@/infrastructure/auth/firebase-config';
import {
  handlePushSend,
  handlePushSendBatch,
  type PushSendDeps,
} from '@/infrastructure/live/pushSendCore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** A single push request is a few hundred bytes; a batch of 50
 * runs to a few tens of KB. 64 KB bounds both with headroom. */
const MAX_BODY_BYTES = 64 * 1024;

/** Per-IP fan-out guard, counted per POST: with batched fan-out
 * an honest scorer needs only a handful of POSTs per event even
 * for hundreds of subscribers; 120/min/IP is far above that while
 * still bounding abuse of the endpoint (each batch is additionally
 * capped at 50 items and gated on a fresh live match). */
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

  const origin = new URL(req.url).origin;
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim() || origin;
  const vapid =
    publicKey && privateKey ? { subject, publicKey, privateKey } : null;

  const { apiKey, projectId } = getFirebaseConfig();
  const deps: PushSendDeps = {
    vapid,
    firebase: { apiKey, projectId },
    origin,
    now,
    fetcher: async (url) => {
      const res = await fetch(url, { cache: 'no-store' });
      return { ok: res.ok, json: () => res.json() as Promise<unknown> };
    },
    sender: async (subscription, payloadJson) => {
      if (!vapid) throw new Error('push-not-configured');
      webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
      await webpush.sendNotification(subscription, payloadJson, { TTL: 300 });
    },
  };

  try {
    // Batch shape (Bug Hunt 4 A-F6): { requests: [...], matchId }.
    // Anything else takes the original single-send path, unchanged.
    const isBatch =
      typeof body === 'object' &&
      body !== null &&
      Array.isArray((body as { requests?: unknown }).requests);
    const result = isBatch
      ? await handlePushSendBatch(body, deps)
      : await handlePushSend(body, deps);
    return NextResponse.json(result.body, { status: result.status });
  } catch {
    return NextResponse.json({ error: 'internal' }, { status: 500 });
  }
}
