/**
 * cloudflare-backup.test.ts — pins for the Cloudflare R2 backup
 * integration (2026-12-20): Worker PUT/GET /backup auth +
 * per-user key isolation + payload round-trip, and the client
 * service's URL derivation / error mapping. Deterministic, no
 * network: R2 and token verification are fakes.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  backupKeyForUid,
  handleBackupRequest,
  type BackupBucket,
  type BackupEnv,
} from '../../workers/push/src/backup';
import { handlePushRequest } from '../../workers/push/src/index';

const BACKUP = JSON.stringify({
  app: 'Cric Scorer Pro',
  version: '2.5.0',
  exportedAt: '2026-12-20T00:00:00.000Z',
  matches: [{ id: 'm1' }],
  matchEvents: [],
  teams: [{ id: 't1' }],
  tournaments: [],
  grounds: [],
  appMetadata: [],
});

function fakeBucket() {
  const store = new Map<string, { text: string; customMetadata?: Record<string, string> }>();
  const bucket: BackupBucket = {
    put: async (key, value, options) => {
      store.set(key, { text: value, customMetadata: options?.customMetadata });
    },
    get: async (key) => {
      const hit = store.get(key);
      return hit ? { text: async () => hit.text, customMetadata: hit.customMetadata } : null;
    },
  };
  return { bucket, store };
}

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Token "tok-<uid>" verifies as <uid>; anything else fails. */
const verify = async (token: string) =>
  token.startsWith('tok-') && token.length > 4 ? token.slice(4) : null;

function req(method: string, token?: string, body?: string): Request {
  return new Request('https://cricprobd-push.taimurshakib7.workers.dev/backup', {
    method,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body,
  });
}

describe('Worker /backup (R2)', () => {
  it('round-trips the exact payload under backups/{uid}.json', async () => {
    const { bucket, store } = fakeBucket();
    const env: BackupEnv = { BACKUPS: bucket };
    const put = await handleBackupRequest(req('PUT', 'tok-userA', BACKUP), env, json, {}, { verifyIdToken: verify });
    expect(put?.status).toBe(200);
    expect([...store.keys()]).toEqual([backupKeyForUid('userA')]);
    expect(store.get(backupKeyForUid('userA'))?.text).toBe(BACKUP);

    const get = await handleBackupRequest(req('GET', 'tok-userA'), env, json, {}, { verifyIdToken: verify });
    expect(get?.status).toBe(200);
    expect(await get?.text()).toBe(BACKUP);
    expect(get?.headers.get('x-backup-exported-at')).toBe('2026-12-20T00:00:00.000Z');
  });

  it('isolates users: another uid cannot read or overwrite', async () => {
    const { bucket, store } = fakeBucket();
    const env: BackupEnv = { BACKUPS: bucket };
    await handleBackupRequest(req('PUT', 'tok-userA', BACKUP), env, json, {}, { verifyIdToken: verify });
    const otherGet = await handleBackupRequest(req('GET', 'tok-userB'), env, json, {}, { verifyIdToken: verify });
    expect(otherGet?.status).toBe(404);
    const otherPut = await handleBackupRequest(
      req('PUT', 'tok-userB', BACKUP.replace('m1', 'm2')),
      env, json, {}, { verifyIdToken: verify },
    );
    expect(otherPut?.status).toBe(200);
    expect(store.get(backupKeyForUid('userA'))?.text).toBe(BACKUP);
    expect(store.get(backupKeyForUid('userB'))?.text).toContain('m2');
  });

  it('rejects missing and invalid tokens with 401', async () => {
    const { bucket } = fakeBucket();
    const env: BackupEnv = { BACKUPS: bucket };
    expect((await handleBackupRequest(req('GET'), env, json, {}, { verifyIdToken: verify }))?.status).toBe(401);
    expect((await handleBackupRequest(req('PUT', 'bogus', BACKUP), env, json, {}, { verifyIdToken: verify }))?.status).toBe(401);
  });

  it('degrades off with 503 when the R2 binding is absent', async () => {
    const res = await handleBackupRequest(req('GET', 'tok-userA'), {}, json, {}, { verifyIdToken: verify });
    expect(res?.status).toBe(503);
  });

  it('refuses non-backup payloads and bad JSON', async () => {
    const { bucket, store } = fakeBucket();
    const env: BackupEnv = { BACKUPS: bucket };
    expect((await handleBackupRequest(req('PUT', 'tok-userA', '{"hello":1}'), env, json, {}, { verifyIdToken: verify }))?.status).toBe(400);
    expect((await handleBackupRequest(req('PUT', 'tok-userA', 'not json'), env, json, {}, { verifyIdToken: verify }))?.status).toBe(400);
    expect(store.size).toBe(0);
  });

  it('returns null for non-backup paths and 405 for other methods', async () => {
    const { bucket } = fakeBucket();
    const env: BackupEnv = { BACKUPS: bucket };
    const other = new Request('https://x.workers.dev/health', { method: 'GET' });
    expect(await handleBackupRequest(other, env, json, {}, { verifyIdToken: verify })).toBeNull();
    expect((await handleBackupRequest(req('DELETE', 'tok-userA'), env, json, {}, { verifyIdToken: verify }))?.status).toBe(405);
  });

  it('shell: /health unchanged, CORS preflight allows PUT/GET for the Pages origin', async () => {
    const health = await handlePushRequest(
      new Request('https://cricprobd-push.taimurshakib7.workers.dev/health'),
      {},
    );
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });

    const preflight = await handlePushRequest(
      new Request('https://cricprobd-push.taimurshakib7.workers.dev/backup', {
        method: 'OPTIONS',
        headers: { Origin: 'https://cricprobd.pages.dev' },
      }),
      {},
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('https://cricprobd.pages.dev');
    expect(preflight.headers.get('access-control-allow-methods')).toContain('PUT');
  });
});

describe('client CloudflareBackupService', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('derives /backup from the Worker origin, null on same-origin fallback', async () => {
    const { getCloudflareBackupUrl } = await import('../infrastructure/storage/CloudflareBackupService');
    vi.stubEnv('NEXT_PUBLIC_PUSH_SEND_URL', 'https://cricprobd-push.taimurshakib7.workers.dev');
    expect(getCloudflareBackupUrl()).toBe('https://cricprobd-push.taimurshakib7.workers.dev/backup');
    vi.stubEnv('NEXT_PUBLIC_PUSH_SEND_URL', '');
    expect(getCloudflareBackupUrl()).toBeNull();
  });

  it('maps 404 to no-backup and sends the bearer token', async () => {
    vi.stubEnv('NEXT_PUBLIC_PUSH_SEND_URL', 'https://cricprobd-push.taimurshakib7.workers.dev');
    const fetchMock = vi.fn(async () => new Response('{}', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    const { fetchBackupFromCloudflare } = await import('../infrastructure/storage/CloudflareBackupService');
    const result = await fetchBackupFromCloudflare(async () => 'tok-userA');
    expect(result).toEqual({ ok: false, error: 'no-backup' });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok-userA');
  });
});
