/**
 * webpush.ts — WebCrypto-only Web Push primitives for the
 * Cloudflare Worker (workers/push). No external dependencies, no
 * Node APIs: everything here runs identically in Workers and in
 * Node 22 (which is how the unit tests exercise it).
 *
 * Three pieces, mirroring what the Vercel route gets from
 * node:crypto + the `web-push` package:
 *  1. createWebCryptoEncDecryptor — decrypts a subscription's
 *     `enc` envelope (RSA-OAEP-SHA-256 wrapped AES-GCM-256),
 *     the exact contract of pushDecryptNode.ts.
 *  2. encryptPushPayload — RFC 8291 aes128gcm message
 *     encryption (ephemeral P-256 ECDH + HKDF + AES-128-GCM,
 *     single record, 0x02 final-record delimiter).
 *  3. createVapidJwt / createWorkerPushSender — RFC 8292 VAPID
 *     ES256 JWT + delivery POST with the same headers and
 *     error shape (error.statusCode) the core expects.
 */

import {
  toPushSendSubscription,
  type PushSendSubscription,
  type PushSender,
} from '../../../src/infrastructure/live/pushSendCore';

// ---------------------------------------------------------------------------
// base64 helpers (Workers has atob/btoa; no Buffer)
// ---------------------------------------------------------------------------

/** Decode base64 or base64url (padding optional) → bytes. */
export function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Encode bytes → base64url without padding. */
export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. Subscription `enc` decryption (WebCrypto twin of pushDecryptNode)
// ---------------------------------------------------------------------------

/**
 * A decryptor bound to the wrap private key (PKCS8, base64 —
 * PUSH_WRAP_PRIVATE_KEY), in the shape PushSendDeps.decryptor
 * expects. The imported CryptoKey is cached for the life of the
 * decryptor (one isolate), so the RSA key import happens once.
 * Null on ANY problem — identical contract to the Node version.
 */
export function createWebCryptoEncDecryptor(
  wrapPrivateKeyPkcs8Base64: string,
): (enc: string) => Promise<PushSendSubscription | null> {
  let keyPromise: Promise<CryptoKey> | null = null;
  const importWrapKey = (): Promise<CryptoKey> => {
    keyPromise ??= globalThis.crypto.subtle.importKey(
      'pkcs8',
      base64ToBytes(wrapPrivateKeyPkcs8Base64),
      { name: 'RSA-OAEP', hash: 'SHA-256' },
      false,
      ['decrypt'],
    );
    return keyPromise;
  };

  return async (enc) => {
    try {
      const parsed: unknown = JSON.parse(enc);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      const { k, iv, ct } = parsed as Record<string, unknown>;
      if (typeof k !== 'string' || typeof iv !== 'string' || typeof ct !== 'string') {
        return null;
      }
      const wrappedKey = base64ToBytes(k);
      const ivBytes = base64ToBytes(iv);
      const ctBytes = base64ToBytes(ct);
      if (wrappedKey.length === 0 || ivBytes.length === 0 || ctBytes.length <= 16) {
        return null;
      }
      const wrapKey = await importWrapKey();
      const aesKeyBytes = new Uint8Array(
        await globalThis.crypto.subtle.decrypt({ name: 'RSA-OAEP' }, wrapKey, wrappedKey),
      );
      if (aesKeyBytes.length !== 32) return null;
      const aesKey = await globalThis.crypto.subtle.importKey(
        'raw',
        aesKeyBytes,
        { name: 'AES-GCM' },
        false,
        ['decrypt'],
      );
      // WebCrypto AES-GCM expects the 16-byte auth tag appended
      // to the ciphertext — exactly the envelope's layout.
      const plain = await globalThis.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: ivBytes },
        aesKey,
        ctBytes,
      );
      return toPushSendSubscription(JSON.parse(new TextDecoder().decode(plain)));
    } catch {
      return null;
    }
  };
}

// ---------------------------------------------------------------------------
// 2. RFC 8291 aes128gcm payload encryption
// ---------------------------------------------------------------------------

export interface SenderKeyPair {
  privateKey: CryptoKey;
  /** 65-byte uncompressed P-256 point (0x04 || x || y). */
  publicKeyRaw: Uint8Array<ArrayBuffer>;
}

/** Import a raw P-256 private scalar + its public point as an
 * ECDH key (JWK import — WebCrypto has no raw private import). */
export async function importEcPrivateKey(
  privateScalar: Uint8Array,
  publicKeyRaw: Uint8Array,
  usages: KeyUsage[],
): Promise<CryptoKey> {
  if (publicKeyRaw.length !== 65 || publicKeyRaw[0] !== 0x04) {
    throw new Error('bad-ec-public-key');
  }
  return globalThis.crypto.subtle.importKey(
    'jwk',
    {
      kty: 'EC',
      crv: 'P-256',
      x: bytesToBase64Url(publicKeyRaw.subarray(1, 33)),
      y: bytesToBase64Url(publicKeyRaw.subarray(33, 65)),
      d: bytesToBase64Url(privateScalar),
    },
    { name: usages.includes('sign') ? 'ECDSA' : 'ECDH', namedCurve: 'P-256' },
    false,
    usages,
  );
}

async function hkdf(
  ikm: Uint8Array<ArrayBuffer>,
  salt: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  length: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await globalThis.crypto.subtle.importKey('raw', ikm, 'HKDF', false, [
    'deriveBits',
  ]);
  const bits = await globalThis.crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info },
    key,
    length * 8,
  );
  return new Uint8Array(bits);
}

const RECORD_SIZE = 4096;

/**
 * Encrypt one push payload for a subscription (RFC 8291):
 * ephemeral P-256 ECDH against the subscription's p256dh, HKDF
 * keyed by the auth secret, AES-128-GCM single record with the
 * 0x02 final-record padding delimiter. Returns the full
 * aes128gcm body: salt(16) || rs(4, BE) || idlen(1) ||
 * sender public key(65) || ciphertext.
 *
 * `salt` and `senderKeys` are injectable only so the RFC 8291
 * Appendix A test vector can pin the output byte-for-byte;
 * production callers omit both (fresh random salt + ephemeral
 * key pair per message, as the RFC requires).
 */
export async function encryptPushPayload(
  keys: { p256dh: string; auth: string },
  plaintext: Uint8Array,
  opts: { salt?: Uint8Array<ArrayBuffer>; senderKeys?: SenderKeyPair } = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const uaPublicRaw = base64ToBytes(keys.p256dh);
  const authSecret = base64ToBytes(keys.auth);
  const salt = opts.salt ?? globalThis.crypto.getRandomValues(new Uint8Array(16));

  let senderKeys = opts.senderKeys;
  if (!senderKeys) {
    const pair = await globalThis.crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits'],
    );
    const publicKeyRaw = new Uint8Array(
      await globalThis.crypto.subtle.exportKey('raw', pair.publicKey),
    );
    senderKeys = { privateKey: pair.privateKey, publicKeyRaw };
  }

  const uaPublic = await globalThis.crypto.subtle.importKey(
    'raw',
    uaPublicRaw,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const ecdhSecret = new Uint8Array(
    await globalThis.crypto.subtle.deriveBits(
      { name: 'ECDH', public: uaPublic },
      senderKeys.privateKey,
      256,
    ),
  );

  // RFC 8291 §3.3: IKM = HKDF(auth_secret, ecdh_secret,
  // "WebPush: info" || 0x00 || ua_public || as_public, 32)
  const keyInfo = concatBytes(
    new TextEncoder().encode('WebPush: info\0'),
    uaPublicRaw,
    senderKeys.publicKeyRaw,
  );
  const ikm = await hkdf(ecdhSecret, authSecret, keyInfo, 32);
  // RFC 8188 aes128gcm: CEK + nonce from HKDF(salt, IKM, ...)
  const cek = await hkdf(
    ikm,
    salt,
    new TextEncoder().encode('Content-Encoding: aes128gcm\0'),
    16,
  );
  const nonce = await hkdf(
    ikm,
    salt,
    new TextEncoder().encode('Content-Encoding: nonce\0'),
    12,
  );

  const cekKey = await globalThis.crypto.subtle.importKey(
    'raw',
    cek,
    { name: 'AES-GCM' },
    false,
    ['encrypt'],
  );
  // Single record: payload || 0x02 (final-record delimiter).
  const record = concatBytes(plaintext, new Uint8Array([0x02]));
  const ciphertext = new Uint8Array(
    await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, cekKey, record),
  );

  const header = new Uint8Array(16 + 4 + 1 + senderKeys.publicKeyRaw.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE, false);
  header[20] = senderKeys.publicKeyRaw.length;
  header.set(senderKeys.publicKeyRaw, 21);
  return concatBytes(header, ciphertext);
}

// ---------------------------------------------------------------------------
// 3. VAPID (RFC 8292) + delivery
// ---------------------------------------------------------------------------

export interface VapidConfig {
  subject: string;
  /** base64url 65-byte uncompressed P-256 point. */
  publicKey: string;
  /** base64url 32-byte private scalar. */
  privateKey: string;
}

/** Mint a VAPID ES256 JWT for one push-service origin. WebCrypto
 * ECDSA signatures are already raw r||s, the JWS form. */
export async function createVapidJwt(
  vapid: VapidConfig,
  audience: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<string> {
  const header = bytesToBase64Url(
    new TextEncoder().encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })),
  );
  const claims = bytesToBase64Url(
    new TextEncoder().encode(
      JSON.stringify({
        aud: audience,
        // 12h, matching the `web-push` package default the
        // Vercel route has always sent.
        exp: nowSeconds + 12 * 60 * 60,
        sub: vapid.subject,
      }),
    ),
  );
  const signingInput = `${header}.${claims}`;
  const key = await importEcPrivateKey(
    base64ToBytes(vapid.privateKey),
    base64ToBytes(vapid.publicKey),
    ['sign'],
  );
  const signature = new Uint8Array(
    await globalThis.crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      new TextEncoder().encode(signingInput),
    ),
  );
  return `${signingInput}.${bytesToBase64Url(signature)}`;
}

/** Error carrying the push service's HTTP status, the shape
 * pushSendCore's isGoneError reads (404/410 → delete document). */
export class PushDeliveryError extends Error {
  statusCode: number;
  constructor(statusCode: number) {
    super(`push-delivery-failed-${statusCode}`);
    this.name = 'PushDeliveryError';
    this.statusCode = statusCode;
  }
}

type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

/**
 * The Worker PushSender: encrypt, sign, POST to the endpoint
 * with the same headers the `web-push` package sends from the
 * Vercel route (TTL 300, aes128gcm). Non-2xx throws
 * PushDeliveryError with statusCode set.
 */
export function createWorkerPushSender(
  vapid: VapidConfig,
  fetcher: FetchFn = (url, init) => fetch(url, init),
): PushSender {
  return async (subscription, payloadJson) => {
    const body = await encryptPushPayload(
      subscription.keys,
      new TextEncoder().encode(payloadJson),
    );
    const jwt = await createVapidJwt(vapid, new URL(subscription.endpoint).origin);
    const res = await fetcher(subscription.endpoint, {
      method: 'POST',
      headers: {
        TTL: '300',
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        Authorization: `vapid t=${jwt}, k=${vapid.publicKey}`,
      },
      body,
    });
    if (!res.ok) throw new PushDeliveryError(res.status);
  };
}
