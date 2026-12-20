/**
 * Cloudflare R2 backup routes (2026-12-20, TAIMUR's order to use
 * a Cloudflare database for the Cricket app).
 *
 * Firestore stays the live database (real-time sync + auth);
 * R2 holds each signed-in user's portable backup JSON — the
 * exact payload StorageManagerService.exportDatabase() produces
 * for the local-file / Google Drive backups — under
 * backups/{uid}.json, so a lost phone can restore from
 * Cloudflare with zero egress cost.
 *
 * Auth is the same Firebase ID-token verification the push core
 * uses (identitytoolkit accounts:lookup); the uid comes only
 * from the verified token, never from the request, so one user
 * cannot read or overwrite another's backup.
 */

import { verifyFirebaseIdToken, type RestFetcher } from '../../../src/infrastructure/live/pushSendCore';

/** Minimal structural R2 binding (avoids a workers-types dep). */
export interface BackupBucket {
  put(
    key: string,
    value: string,
    options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> },
  ): Promise<unknown>;
  get(key: string): Promise<{
    text(): Promise<string>;
    customMetadata?: Record<string, string>;
  } | null>;
}

export interface BackupEnv {
  BACKUPS?: BackupBucket;
  FIREBASE_API_KEY?: string;
  FIREBASE_PROJECT_ID?: string;
}

/** Same cap the client enforces (StorageManagerService.MAX_BACKUP_BYTES). */
export const MAX_BACKUP_BYTES = 25 * 1024 * 1024;

export function backupKeyForUid(uid: string): string {
  return `backups/${uid}.json`;
}

export interface BackupDeps {
  /** Test seam; defaults to the real identitytoolkit lookup. */
  verifyIdToken?: (idToken: string) => Promise<string | null>;
  fetcher?: RestFetcher;
}

type JsonResponder = (status: number, body: Record<string, unknown>) => Response;

function defaultFetcher(): RestFetcher {
  return async (url, init) => {
    const res = await fetch(url, { method: init?.method ?? 'GET', headers: init?.headers, body: init?.body });
    return { ok: res.ok, json: () => res.json().catch(() => ({})) as Promise<unknown> };
  };
}

/**
 * Handles PUT/GET /backup. Returns null when the path is not
 * /backup so the push shell keeps its existing behaviour.
 */
export async function handleBackupRequest(
  request: Request,
  env: BackupEnv,
  json: JsonResponder,
  cors: Record<string, string>,
  deps: BackupDeps = {},
): Promise<Response | null> {
  if (new URL(request.url).pathname !== '/backup') return null;
  if (request.method !== 'PUT' && request.method !== 'GET') {
    return json(405, { error: 'method-not-allowed' });
  }
  if (!env.BACKUPS) return json(503, { error: 'backup-not-configured' });

  const authHeader = request.headers.get('authorization') ?? '';
  const idToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice('bearer '.length).trim()
    : '';
  const verify =
    deps.verifyIdToken ??
    ((token: string) =>
      verifyFirebaseIdToken(
        token,
        { apiKey: env.FIREBASE_API_KEY?.trim() ?? '', projectId: env.FIREBASE_PROJECT_ID?.trim() ?? '' },
        deps.fetcher ?? defaultFetcher(),
      ));
  const uid = idToken ? await verify(idToken) : null;
  if (!uid) return json(401, { error: 'unauthorized' });
  const key = backupKeyForUid(uid);

  if (request.method === 'GET') {
    const object = await env.BACKUPS.get(key);
    if (!object) return json(404, { error: 'no-backup' });
    const text = await object.text();
    return new Response(text, {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        ...(object.customMetadata?.exportedAt
          ? { 'X-Backup-Exported-At': object.customMetadata.exportedAt }
          : {}),
        ...cors,
      },
    });
  }

  // PUT — store the exact exportDatabase payload.
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BACKUP_BYTES) {
    return json(413, { error: 'body-too-large' });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return json(400, { error: 'bad-json' });
  }
  // Shape gate: only a real Cric Scorer Pro backup envelope may
  // occupy the bucket (the client's parseBackup re-validates
  // every record on restore; this just refuses arbitrary blobs).
  const record = parsed as Record<string, unknown> | null;
  if (
    !record ||
    typeof record !== 'object' ||
    record.app !== 'Cric Scorer Pro' ||
    !Array.isArray(record.matches) ||
    !Array.isArray(record.teams)
  ) {
    return json(400, { error: 'not-a-backup' });
  }
  const exportedAt = typeof record.exportedAt === 'string' ? record.exportedAt : new Date().toISOString();
  await env.BACKUPS.put(key, text, {
    httpMetadata: { contentType: 'application/json' },
    customMetadata: { exportedAt, uid },
  });
  return json(200, { ok: true, exportedAt, bytes: new TextEncoder().encode(text).length });
}
