/**
 * Cloudflare KV backup client (2026-12-20).
 *
 * Firestore remains the live database; this stores the exact
 * portable backup payload (StorageManagerService.exportDatabase,
 * same format as the local-file and Google Drive backups) in
 * Cloudflare KV through the cricprobd-push Worker, keyed by the
 * signed-in user's Firebase uid. The Worker verifies the ID
 * token server-side — the client never names the storage key.
 */

import { getPushSendUrl } from '@/infrastructure/live/LivePushService';
import { StorageManagerService } from './StorageManagerService';

/**
 * The backup endpoint lives on the same Worker origin as push.
 * When NEXT_PUBLIC_PUSH_SEND_URL is unset the client falls back
 * to the same-origin Vercel route, which has no KV — backup is
 * then honestly unavailable rather than silently failing.
 */
export function getCloudflareBackupUrl(): string | null {
  const pushUrl = getPushSendUrl();
  try {
    return new URL('/backup', pushUrl).toString();
  } catch {
    return null;
  }
}

export interface CloudflareBackupSaveResult {
  ok: boolean;
  exportedAt?: string;
  stats?: { matches: number; teams: number; tournaments: number; grounds: number };
  error?: 'not-configured' | 'unauthorized' | 'too-large' | 'failed';
}

export interface CloudflareBackupFetchResult {
  ok: boolean;
  jsonString?: string;
  exportedAt?: string;
  error?: 'not-configured' | 'unauthorized' | 'no-backup' | 'failed';
}

type TokenProvider = () => Promise<string>;

async function authedFetch(
  url: string,
  getIdToken: TokenProvider,
  init: RequestInit,
): Promise<Response> {
  const token = await getIdToken();
  return fetch(url, {
    ...init,
    headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` },
  });
}

export async function saveBackupToCloudflare(
  getIdToken: TokenProvider,
): Promise<CloudflareBackupSaveResult> {
  const url = getCloudflareBackupUrl();
  if (!url) return { ok: false, error: 'not-configured' };
  try {
    // Offline Phase 2: export inside the try — a Dexie failure
    // used to escape as an unhandled rejection and a silent
    // dead tap in the backup section.
    const { jsonString, stats } = await StorageManagerService.exportDatabase();
    if (new TextEncoder().encode(jsonString).length > StorageManagerService.MAX_BACKUP_BYTES) {
      return { ok: false, error: 'too-large' };
    }
    const res = await authedFetch(url, getIdToken, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: jsonString,
    });
    if (res.status === 401) return { ok: false, error: 'unauthorized' };
    if (res.status === 503) return { ok: false, error: 'not-configured' };
    if (res.status === 413) return { ok: false, error: 'too-large' };
    if (!res.ok) return { ok: false, error: 'failed' };
    const body = (await res.json().catch(() => ({}))) as { exportedAt?: string };
    return { ok: true, exportedAt: body.exportedAt, stats };
  } catch {
    return { ok: false, error: 'failed' };
  }
}

export async function fetchBackupFromCloudflare(
  getIdToken: TokenProvider,
): Promise<CloudflareBackupFetchResult> {
  const url = getCloudflareBackupUrl();
  if (!url) return { ok: false, error: 'not-configured' };
  try {
    const res = await authedFetch(url, getIdToken, { method: 'GET' });
    if (res.status === 401) return { ok: false, error: 'unauthorized' };
    if (res.status === 404) return { ok: false, error: 'no-backup' };
    if (res.status === 503) return { ok: false, error: 'not-configured' };
    if (!res.ok) return { ok: false, error: 'failed' };
    const jsonString = await res.text();
    return {
      ok: true,
      jsonString,
      exportedAt: res.headers.get('x-backup-exported-at') ?? undefined,
    };
  } catch {
    return { ok: false, error: 'failed' };
  }
}
