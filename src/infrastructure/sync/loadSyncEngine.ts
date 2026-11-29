/**
 * Lazy accessor for SyncEngine (ranked-list item #1, 2026-11-28).
 *
 * SyncEngine statically imports ../auth/firebase and
 * ../auth/supabase, so every module that statically imported
 * SyncEngine dragged the Firebase + Supabase SDK chunks
 * (~237.5 KB gzip) into its route's eager First Load bundle —
 * including routes that only ever call SyncEngine.queueMutation
 * after a local Dexie write (the repositories) or from an effect
 * / click handler (profile page, sync-conflicts section).
 *
 * This module is the ONLY static bridge to SyncEngine for those
 * callers: it holds no static import of SyncEngine itself, so
 * importing it costs nothing, and the first loadSyncEngine()
 * call performs the dynamic import() and caches the module
 * promise for every later call. The SyncEngine class is a
 * static-method class (no instance), so the cached promise
 * resolves to the class itself.
 *
 * A rejected load (e.g. chunk fetch failed offline on a first
 * visit) clears the cache so a later call can retry instead of
 * replaying the same rejection forever.
 *
 * Callers must only invoke this from async methods, effects or
 * event handlers — never during render — matching the repo's
 * existing dynamic-import pattern (SyncContext, careerStats).
 */

type SyncEngineClass = typeof import('./SyncEngine')['SyncEngine'];

let cachedModule: Promise<typeof import('./SyncEngine')> | null = null;

export function loadSyncEngineModule(): Promise<typeof import('./SyncEngine')> {
  if (!cachedModule) {
    cachedModule = import('./SyncEngine').catch((err) => {
      cachedModule = null;
      throw err;
    });
  }
  return cachedModule;
}

export async function loadSyncEngine(): Promise<SyncEngineClass> {
  const mod = await loadSyncEngineModule();
  return mod.SyncEngine;
}
