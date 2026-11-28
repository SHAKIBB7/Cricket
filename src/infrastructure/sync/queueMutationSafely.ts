/**
 * Bug hunt 3 (2026-11-28) D3-1: never-throws outbox enqueue for
 * the repositories.
 *
 * The v2.2.15 lazy-load conversion replaced the repositories'
 * static SyncEngine import with `await loadSyncEngine()` at 13
 * queue sites — with no try/catch. The loader RETHROWS when the
 * SyncEngine chunk fails to load (offline first visit, or stale
 * chunk hashes right after a deploy), and it does so AFTER the
 * caller's Dexie write has already committed. The rejection
 * propagated out of saveMatch / deleteMatch / saveGround / …:
 * the caller was told an operation that actually landed locally
 * had failed, no outbox op was queued, the P3-M4
 * recordQueueFailure safety net was never reached, and
 * deleteMatch never ran its D-H3 live unpublish — so the
 * "deleted" match resurrected on the next pull.
 *
 * This helper restores the pre-lazy contract (SyncEngine's own
 * queueMutation never throws) across the lazy boundary:
 *
 *  - Engine loads: queueMutation runs; a `false` result routes
 *    into SyncEngine.recordQueueFailure exactly as before.
 *  - Engine fails to LOAD: the failure is recorded in the SAME
 *    durable surface recordQueueFailure writes — the
 *    'sync_queue_error' app_metadata record the profile page
 *    surfaces — written directly here, because the engine class
 *    that owns recordQueueFailure is precisely what failed to
 *    load. The record stays PENDING locally, the failure is
 *    visible instead of silent, and the caller NEVER sees a
 *    throw for a write that already committed.
 *
 * Returns the queueMutation result (false when nothing could be
 * queued). Callers that only need the never-throws guarantee can
 * ignore it.
 */

import { db } from '../database/dexie-db';
import type { SyncQueueRecord } from '../database/dexie-db';
import { loadSyncEngine } from './loadSyncEngine';

export async function queueMutationSafely(
  operationType: SyncQueueRecord['operationType'],
  payload: unknown,
  entityId?: string,
): Promise<boolean> {
  try {
    const SyncEngine = await loadSyncEngine();
    const queued = await SyncEngine.queueMutation(operationType, payload, entityId);
    if (!queued) {
      await SyncEngine.recordQueueFailure(entityId, operationType);
    }
    return queued;
  } catch (err) {
    // The SyncEngine chunk itself failed to load (or, defensively,
    // something in the queue path threw despite its never-throws
    // contract). Record the failure durably in the exact shape
    // SyncEngine.recordQueueFailure writes, so the profile page's
    // queue-failure surface shows it — never swallow it, and
    // never rethrow into a caller whose local write committed.
    try {
      await db.app_metadata.put({
        key: 'sync_queue_error',
        value: {
          entityId: entityId ?? null,
          operationType,
          error: err instanceof Error ? err.message : String(err),
          at: new Date().toISOString(),
        },
        updatedAt: new Date().toISOString(),
      });
    } catch {
      // Best effort only — the durable record must never become
      // a new failure source for the save/delete itself.
    }
    return false;
  }
}
