/**
 * push-worker.test.ts — pins for the Cloudflare Worker push
 * backend (workers/push), the WebCrypto twin of the Vercel
 * route's node:crypto + `web-push` wiring:
 *
 *  - RFC 8291 Appendix A / §5 encryption vector, byte-for-byte
 *    (the published example, not recorded output).
 *  - WebCrypto `enc` decryptor against a client-style envelope
 *    (RSA-OAEP wrap + AES-GCM, exactly as LivePushService
 *    produces it), cross-checked with the Node decryptor so the
 *    two platforms provably read the same subscriptions.
 *  - VAPID JWT structure + ES256 signature verification.
 *  - Sender error shape: a mocked 410 rejects with
 *    error.statusCode === 410 (what pushSendCore's isGoneError
 *    reads to clean up gone subscriptions).
 *  - Worker shell: CORS preflight, method/body guards, and the
 *    503/401 degrade-off answers mirroring the Node route.
 *
 * Deterministic, no network: fetch is mocked, keys are generated
 * per run except the fixed RFC vector.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  base64ToBytes,
  bytesToBase64Url,
  createVapidJwt,
  createWebCryptoEncDecryptor,
  createWorkerPushSender,
  encryptPushPayload,
  importEcPrivateKey,
} from '../../workers/push/src/webpush';
import { handlePushRequest } from '../../workers/push/src/index';
import { decryptPushSubscriptionEnc } from '../infrastructure/live/pushDecryptNode';

// ---------------------------------------------------------------------------
// RFC 8291 §5 / Appendix A worked example
// ---------------------------------------------------------------------------

const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  uaPublic:
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  authSecret: 'BTBZMqHH6r4Tts7J_aSIgg',
  asPublic:
    'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  expectedBody:
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml' +
    'mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT' +
    'pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

describe('encryptPushPayload (RFC 8291 aes128gcm)', () => {
  it('reproduces the RFC 8291 §5 example byte-for-byte', async () => {
    const senderPrivate = await importEcPrivateKey(
      base64ToBytes(RFC.asPrivate),
      base64ToBytes(RFC.asPublic),
      ['deriveBits'],
    );
    const body = await encryptPushPayload(
      { p256dh: RFC.uaPublic, auth: RFC.authSecret },
      new TextEncoder().encode(RFC.plaintext),
      {
        salt: base64ToBytes(RFC.salt),
        senderKeys: {
          privateKey: senderPrivate,
          publicKeyRaw: base64ToBytes(RFC.asPublic),
        },
      },
    );
    expect(bytesToBase64Url(body)).toBe(RFC.expectedBody);
    // Header layout: salt(16) || rs(4) || idlen(1) || key(65).
    expect(body.length).toBe(86 + RFC.plaintext.length + 1 + 16);
    expect(new DataView(body.buffer, body.byteOffset).getUint32(16, false)).toBe(4096);
    expect(body[20]).toBe(65);
  });

  it('fresh salt + ephemeral key per message (no injected opts)', async () => {
    const keys = { p256dh: RFC.uaPublic, auth: RFC.authSecret };
    const plain = new TextEncoder().encode('{"title":"WICKET"}');
    const a = await encryptPushPayload(keys, plain);
    const b = await encryptPushPayload(keys, plain);
    expect(bytesToBase64Url(a)).not.toBe(bytesToBase64Url(b));
    expect(a.length).toBe(86 + plain.length + 1 + 16);
  });
});

// ---------------------------------------------------------------------------
// WebCrypto decryptor vs client envelope + Node decryptor
// ---------------------------------------------------------------------------

const MATERIAL = {
  endpoint: 'https://push.example/sub-123',
  p256dh: RFC.uaPublic,
  auth: RFC.authSecret,
};

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** Produce an `enc` envelope exactly as the client does
 * (LivePushService.encryptPushSubscriptionMaterial). */
async function clientEnvelope(
  material: typeof MATERIAL,
  wrapPublicKey: CryptoKey,
): Promise<string> {
  const subtle = globalThis.crypto.subtle;
  const aesKey = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, [
    'encrypt',
    'decrypt',
  ]);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const cipherText = new Uint8Array(
    await subtle.encrypt(
      { name: 'AES-GCM', iv },
      aesKey,
      new TextEncoder().encode(JSON.stringify(material)),
    ),
  );
  const rawAesKey = new Uint8Array(await subtle.exportKey('raw', aesKey));
  const wrappedKey = new Uint8Array(
    await subtle.encrypt({ name: 'RSA-OAEP' }, wrapPublicKey, rawAesKey),
  );
  return JSON.stringify({
    k: bytesToBase64(wrappedKey),
    iv: bytesToBase64(iv),
    ct: bytesToBase64(cipherText),
  });
}

describe('createWebCryptoEncDecryptor', () => {
  it('round-trips a client envelope and agrees with the Node decryptor', async () => {
    const pair = await globalThis.crypto.subtle.generateKey(
      {
        name: 'RSA-OAEP',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['encrypt', 'decrypt'],
    );
    const pkcs8 = new Uint8Array(
      await globalThis.crypto.subtle.exportKey('pkcs8', pair.privateKey),
    );
    const wrapPrivateB64 = bytesToBase64(pkcs8);
    const enc = await clientEnvelope(MATERIAL, pair.publicKey);

    const expected = {
      endpoint: MATERIAL.endpoint,
      keys: { p256dh: MATERIAL.p256dh, auth: MATERIAL.auth },
    };
    const decrypt = createWebCryptoEncDecryptor(wrapPrivateB64);
    await expect(decrypt(enc)).resolves.toEqual(expected);
    // Same envelope, Node platform: identical result.
    expect(decryptPushSubscriptionEnc(enc, wrapPrivateB64)).toEqual(expected);
    // Cached CryptoKey: a second call still works.
    await expect(decrypt(enc)).resolves.toEqual(expected);
  });

  it('null on tampered, malformed, or wrong-key envelopes', async () => {
    const pair = await globalThis.crypto.subtle.generateKey(
      {
        name: 'RSA-OAEP',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['encrypt', 'decrypt'],
    );
    const other = await globalThis.crypto.subtle.generateKey(
      {
        name: 'RSA-OAEP',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['encrypt', 'decrypt'],
    );
    const pkcs8 = bytesToBase64(
      new Uint8Array(await globalThis.crypto.subtle.exportKey('pkcs8', pair.privateKey)),
    );
    const otherPkcs8 = bytesToBase64(
      new Uint8Array(await globalThis.crypto.subtle.exportKey('pkcs8', other.privateKey)),
    );
    const enc = await clientEnvelope(MATERIAL, pair.publicKey);

    const parsed = JSON.parse(enc) as { k: string; iv: string; ct: string };
    const ctBytes = base64ToBytes(parsed.ct);
    ctBytes[0] ^= 0xff;
    const tampered = JSON.stringify({ ...parsed, ct: bytesToBase64(ctBytes) });

    const decrypt = createWebCryptoEncDecryptor(pkcs8);
    await expect(decrypt(tampered)).resolves.toBeNull();
    await expect(decrypt('not json')).resolves.toBeNull();
    await expect(decrypt('{}')).resolves.toBeNull();
    await expect(decrypt('')).resolves.toBeNull();
    await expect(createWebCryptoEncDecryptor(otherPkcs8)(enc)).resolves.toBeNull();
    // Node twin agrees on the tamper.
    expect(decryptPushSubscriptionEnc(tampered, pkcs8)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// VAPID JWT + sender
// ---------------------------------------------------------------------------

async function makeVapid() {
  const pair = await globalThis.crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const publicRaw = new Uint8Array(
    await globalThis.crypto.subtle.exportKey('raw', pair.publicKey),
  );
  const jwk = await globalThis.crypto.subtle.exportKey('jwk', pair.privateKey);
  return {
    pair,
    vapid: {
      subject: 'mailto:test@example.com',
      publicKey: bytesToBase64Url(publicRaw),
      privateKey: jwk.d as string,
    },
  };
}

describe('createVapidJwt', () => {
  it('mints an ES256 JWT whose signature verifies with the public key', async () => {
    const { pair, vapid } = await makeVapid();
    const now = 1_700_000_000;
    const jwt = await createVapidJwt(vapid, 'https://push.example', now);
    const [headerB64, claimsB64, signatureB64] = jwt.split('.');
    expect(JSON.parse(new TextDecoder().decode(base64ToBytes(headerB64)))).toEqual({
      typ: 'JWT',
      alg: 'ES256',
    });
    expect(JSON.parse(new TextDecoder().decode(base64ToBytes(claimsB64)))).toEqual({
      aud: 'https://push.example',
      exp: now + 12 * 60 * 60,
      sub: 'mailto:test@example.com',
    });
    const valid = await globalThis.crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      pair.publicKey,
      base64ToBytes(signatureB64),
      new TextEncoder().encode(`${headerB64}.${claimsB64}`),
    );
    expect(valid).toBe(true);
  });
});

describe('createWorkerPushSender', () => {
  const subscription = {
    endpoint: 'https://push.example/sub-123',
    keys: { p256dh: RFC.uaPublic, auth: RFC.authSecret },
  };

  it('POSTs aes128gcm with VAPID auth and resolves on 201', async () => {
    const { vapid } = await makeVapid();
    const fetcher = vi.fn(async () => new Response(null, { status: 201 }));
    const send = createWorkerPushSender(vapid, fetcher);
    await send(subscription, '{"title":"WICKET"}');
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(subscription.endpoint);
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers.TTL).toBe('300');
    expect(headers['Content-Encoding']).toBe('aes128gcm');
    expect(headers['Content-Type']).toBe('application/octet-stream');
    expect(headers.Authorization).toMatch(
      new RegExp(`^vapid t=[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+, k=${vapid.publicKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`),
    );
    expect((init.body as Uint8Array).length).toBeGreaterThan(86);
  });

  it('throws an error carrying statusCode 410 on a gone subscription', async () => {
    const { vapid } = await makeVapid();
    const fetcher = vi.fn(async () => new Response(null, { status: 410 }));
    const send = createWorkerPushSender(vapid, fetcher);
    const error = await send(subscription, '{"title":"WICKET"}').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as { statusCode?: unknown }).statusCode).toBe(410);
  });
});

// ---------------------------------------------------------------------------
// Worker shell (CORS + guards + degrade-off)
// ---------------------------------------------------------------------------

describe('handlePushRequest shell', () => {
  const notifyBody = JSON.stringify({
    matchId: 'm-1',
    topic: 'match:m-1',
    kind: 'start',
    params: { teamA: 'A', teamB: 'B' },
  });

  it('answers CORS preflight for the Pages origin only', async () => {
    const ok = await handlePushRequest(
      new Request('https://cricprobd-push.example/', {
        method: 'OPTIONS',
        headers: { origin: 'https://cricprobd.pages.dev' },
      }),
      {},
    );
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe(
      'https://cricprobd.pages.dev',
    );
    expect(ok.headers.get('access-control-allow-headers')).toContain('Authorization');

    const denied = await handlePushRequest(
      new Request('https://cricprobd-push.example/', {
        method: 'OPTIONS',
        headers: { origin: 'https://evil.example' },
      }),
      {},
    );
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('GET /health answers 200 {ok:true} before the method check', async () => {
    const health = await handlePushRequest(
      new Request('https://cricprobd-push.example/health', { method: 'GET' }),
      {},
    );
    expect(health.status).toBe(200);
    await expect(health.json()).resolves.toEqual({ ok: true });
  });

  it('405 on non-POST, 400 on bad JSON, 413 on oversized body', async () => {
    const get = await handlePushRequest(
      new Request('https://cricprobd-push.example/', { method: 'GET' }),
      {},
    );
    expect(get.status).toBe(405);

    const bad = await handlePushRequest(
      new Request('https://cricprobd-push.example/', {
        method: 'POST',
        body: 'not json',
      }),
      {},
    );
    expect(bad.status).toBe(400);
    await expect(bad.json()).resolves.toEqual({ error: 'bad-json' });

    const big = await handlePushRequest(
      new Request('https://cricprobd-push.example/', {
        method: 'POST',
        body: JSON.stringify({ pad: 'x'.repeat(17 * 1024) }),
      }),
      {},
    );
    expect(big.status).toBe(413);
    await expect(big.json()).resolves.toEqual({ error: 'body-too-large' });
  });

  it('503 push-not-configured without secrets; 401 without a token when configured', async () => {
    const unconfigured = await handlePushRequest(
      new Request('https://cricprobd-push.example/', {
        method: 'POST',
        body: notifyBody,
        headers: { origin: 'https://cricprobd.pages.dev' },
      }),
      {},
    );
    expect(unconfigured.status).toBe(503);
    await expect(unconfigured.json()).resolves.toEqual({
      error: 'push-not-configured',
    });
    expect(unconfigured.headers.get('access-control-allow-origin')).toBe(
      'https://cricprobd.pages.dev',
    );

    const noToken = await handlePushRequest(
      new Request('https://cricprobd-push.example/', {
        method: 'POST',
        body: notifyBody,
      }),
      {
        VAPID_PUBLIC_KEY: 'pub',
        VAPID_PRIVATE_KEY: 'priv',
        PUSH_WRAP_PRIVATE_KEY: 'wrap',
        FIREBASE_API_KEY: 'api-key',
        FIREBASE_PROJECT_ID: 'proj',
      },
    );
    expect(noToken.status).toBe(401);
    await expect(noToken.json()).resolves.toEqual({ error: 'unauthorized' });
  });
});
