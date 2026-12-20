/**
 * pushDecryptNode — the Node implementation of the push
 * subscription `enc` decryptor (server-only; used by the Vercel
 * route src/app/api/push/send/route.ts).
 *
 * Moved verbatim out of pushSendCore (2026-12-20) so the core is
 * platform-free and bundles unchanged for the Cloudflare Worker
 * (workers/push), which injects a WebCrypto decryptor honouring
 * the identical contract. Behaviour here is byte-for-byte the
 * pre-move implementation.
 */

import { createDecipheriv, createPrivateKey, privateDecrypt, constants } from 'node:crypto';
import {
  toPushSendSubscription,
  type PushSendSubscription,
} from './pushSendCore';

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
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const { k, iv, ct } = parsed as Record<string, unknown>;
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

/** A decryptor bound to one wrap private key, in the shape
 * PushSendDeps.decryptor expects. */
export function createNodeEncDecryptor(
  wrapPrivateKeyPkcs8Base64: string,
): (enc: string) => PushSendSubscription | null {
  return (enc) => decryptPushSubscriptionEnc(enc, wrapPrivateKeyPkcs8Base64);
}
