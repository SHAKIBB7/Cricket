/**
 * Lazy accessor for LivePublishService (Wave P, audit #23).
 *
 * LivePublishService statically imports firebase/firestore and
 * ../auth/firebase, so every module that statically imported it
 * dragged the Firestore SDK chunk (~71 KB gzip) into its route's
 * eager First Load bundle — including the score route, where only
 * scorers who actually broadcast (Go Live) ever need it. The score
 * page was the last static importer (MatchRepository and
 * AuthContext already dynamic-import the service).
 *
 * This module mirrors infrastructure/sync/loadSyncEngine.ts: it
 * holds no static import of the service, the first call performs
 * the dynamic import() and caches the module promise, and a
 * rejected load clears the cache so a later call can retry.
 * Callers invoke it from effects / handlers / fire-and-forget
 * publish paths — never during render.
 */

type LivePublishModule = typeof import('./LivePublishService');

let cachedModule: Promise<LivePublishModule> | null = null;

export function loadLivePublishServiceModule(): Promise<LivePublishModule> {
  if (!cachedModule) {
    cachedModule = import('./LivePublishService').catch((err) => {
      cachedModule = null;
      throw err;
    });
  }
  return cachedModule;
}

export async function loadLivePublishService(): Promise<LivePublishModule> {
  return loadLivePublishServiceModule();
}
