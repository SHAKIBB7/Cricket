/**
 * LivePublishService — publishes public live-match snapshots to
 * Firestore `live_matches/{matchId}` (Live Spectating, 2026-11-25).
 *
 * Design constraints:
 * - Scoring must NEVER block or fail because of publishing: every entry
 *   point is fire-and-forget, all errors are swallowed after recording
 *   the snapshot as pending.
 * - Ball events arrive in bursts (and persistState can be called many
 *   times per second during edits), so writes are throttled per match:
 *   leading edge immediate, then at most one write per MIN_INTERVAL_MS
 *   with a trailing send of the latest snapshot.
 * - Offline is normal at a cricket ground: a failed write keeps the
 *   latest snapshot pending and retries on the next publish call and
 *   on the browser 'online' event.
 * - When Firebase is not configured the service is a complete no-op.
 *
 * Bug hunt 2026-11-26 hardening (D-H2, D-H3, D-L1, D-L2, D-M3):
 * - A failed write no longer reschedules with a 0 ms wait: retries use
 *   exponential backoff (2s → 60s) and park after MAX_FAILURES
 *   consecutive failures until a fresh publish call or an 'online'
 *   event re-arms them. The old code derived the wait from a
 *   lastSentAt that only advanced on success, so any persistent
 *   rejection (e.g. rules not yet deployed) spun a tight loop for the
 *   whole session. (Phase 1, 2026-12-01: the publish-health layer
 *   below additionally re-arms a parked entry every ~10s while the
 *   broadcast is failing — bounded per failure episode — and
 *   records every outcome for the scorer-facing health UI.)
 * - A cleanly-sent entry is evicted from the pending map; the 'online'
 *   hook only re-flushes entries that actually hold unsent changes.
 * - Unpublish deletes are no longer best-effort: a failed delete is
 *   recorded in a localStorage-backed queue and retried on later app
 *   activity (publish calls, 'online' events, service init), so a
 *   deleted match does not stay public just because the scorer was
 *   offline when they deleted it.
 * - A completed snapshot schedules its own removal
 *   (COMPLETED_RETAIN_MS later) through the same queue, so finished
 *   matches do not accumulate as public documents forever.
 * - clearLivePublishState() drops all pending snapshots and timers;
 *   AuthContext calls it on sign-out so a previous user's queued
 *   snapshots cannot keep retrying under a dead session.
 *
 * Bug Hunt 4 (2026-12-02) follow-ups:
 * - A-F3: publish calls no longer reset an entry's failure count
 *   (only a successful write — or a genuine 'online' event — does),
 *   and the flush gate honours the backoff schedule (nextRetryAt),
 *   so an outage is no longer met with an immediate write attempt
 *   on every ball.
 * - A-F2: a no-change publish whose remembered document is older
 *   than 10 minutes sends a one-field heartbeat write (updatedAtMs
 *   only), so an idle-but-live broadcast never crosses the
 *   viewers' 45-min hard-off during a rain delay.
 * - A-F4: unpublish tombstones the match before awaiting an
 *   in-flight flush, so the flush's late bookkeeping cannot
 *   resurrect the delta baseline or the health record it clears.
 *
 * Bug Hunt 5 (2026-12-03) follow-ups:
 * - A5-1: the unpublish cleanup is epoch-guarded — if the match
 *   was re-broadcast while the unpublish awaited an in-flight
 *   flush, the deferred cleanup (state clears + deleteDoc) does
 *   not run at all; the new broadcast owns the document.
 * - A5-9: a no-change stretch verifies the server document still
 *   exists at most once per EXISTENCE_CHECK_INTERVAL_MS and
 *   restores it with a full write when it was deleted behind the
 *   service's back, instead of reporting ok until the next
 *   heartbeat while the match is missing.
 * - A5-5: a parked entry recovers through ordinary publishes
 *   after a long cooldown (PARK_RECOVERY_COOLDOWN_MS): the first
 *   publish past the cooldown starts one fresh bounded episode,
 *   restoring the Phase-1 contract that a fresh publish call
 *   which fails starts a new episode.
 *
 * Bug Hunt 6 (2026-12-05) follow-up:
 * - BH6-57: a claim-holding co-scorer may publish and update the
 *   live document (the rules admit the claim holder) but may
 *   NEVER delete it — delete is owner-only. Their unpublish
 *   therefore failed permission-denied on every attempt and the
 *   D-H3 queue retried it forever, leaving the finished match
 *   publicly "live" for hours. A permission-denied delete by a
 *   caller who is not the document's owner now falls back to one
 *   final 'completed' snapshot (an update the claim holder IS
 *   admitted for) and clears local state exactly as a successful
 *   delete does; owner failures, unknown identities and failed
 *   fallbacks keep the D-H3 pending retry.
 */

import { deleteDoc, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { auth, checkFirebaseConfigured, firestore } from '../auth/firebase';
import { notifyPublishedSnapshot, resetLivePushNotifyState } from './LivePushService';
import type { LiveMatchDocument, LiveMatchSnapshot } from '@/domain/live/types';

const COLLECTION = 'live_matches';
const MIN_INTERVAL_MS = 1500;
const MAX_FAILURES = 6;
/** Bug Hunt 7: upper bound for one Firestore live write (see the
 * timeout race in flushLiveMatchInner). */
const WRITE_TIMEOUT_MS = 20_000;
const BACKOFF_BASE_MS = 2000;
const BACKOFF_MAX_MS = 60_000;
const COMPLETED_RETAIN_MS = 30 * 60 * 1000;
/** Bug Hunt 4 A-F2: a no-change publish whose remembered document
 * is older than this refreshes the server document's updatedAtMs
 * with a one-field heartbeat write, so an idle live match never
 * crosses the viewers' 45-min hard-off
 * (domain/live/liveFreshness) while its scorer's app is open.
 * The score page re-publishes on a 5-min heartbeat timer
 * (2026-12-20); the write itself lands at most every 10 min. */
const HEARTBEAT_REFRESH_MS = 10 * 60 * 1000;
/** Bug Hunt 5 A5-9: during a no-change stretch the server
 * document's existence is verified (one getDoc) at most once per
 * this interval; a missing document is restored immediately with
 * a full write instead of waiting for the heartbeat. */
const EXISTENCE_CHECK_INTERVAL_MS = 5 * 60 * 1000;
/** Bug Hunt 5 A5-5: once an entry is parked (backoff ladder
 * exhausted), the first ordinary publish at least this long
 * after parking starts one fresh bounded episode. */
const PARK_RECOVERY_COOLDOWN_MS = 15 * 60 * 1000;
const PENDING_DELETES_KEY = 'csp:livePendingDeletes';

interface PendingEntry {
  ownerUid: string;
  snapshot: LiveMatchSnapshot;
  lastSentAt: number;
  failures: number;
  /** Epoch ms before which a retry must not be attempted
   * (Bug Hunt 4 A-F3); 0 when no backoff is in force. */
  nextRetryAt: number;
  /** Epoch ms when the backoff ladder parked this entry
   * (Bug Hunt 5 A5-5); 0 when not parked. */
  parkedAt: number;
  dirty: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  inFlight: boolean;
}

interface PendingDelete {
  matchId: string;
  /** Epoch ms before which the delete should not be attempted yet. */
  notBefore: number;
}

const pending = new Map<string, PendingEntry>();
/** Throttle memory that survives entry eviction. */
const lastSentByMatch = new Map<string, number>();
/**
 * Matches whose broadcast has been stopped (Bug Hunt 4 A-F4).
 * unpublishLiveMatch tombstones a match BEFORE awaiting any
 * in-flight flush, and the flush's post-write bookkeeping checks
 * the tombstone and no-ops — otherwise the flush's markSent /
 * health record would resurrect exactly the state unpublish is
 * clearing. publishLiveMatch lifts the tombstone (a fresh
 * broadcast of the same match supersedes the old one).
 */
const offAirMatches = new Set<string>();
/**
 * Per-match unpublish epoch (Bug Hunt 5 A5-1). unpublishLiveMatch
 * captures the epoch when it starts; publishLiveMatch bumps it
 * when it lifts a tombstone for a re-broadcast. After awaiting an
 * in-flight flush, the unpublish runs its deferred cleanup ONLY
 * when the epoch is unchanged and the match is still tombstoned —
 * otherwise the re-broadcast owns the document and the cleanup
 * (which includes deleteDoc) would delete the NEW broadcast's
 * document and wipe its state.
 */
const unpublishEpochByMatch = new Map<string, number>();

function bumpUnpublishEpoch(matchId: string): void {
  unpublishEpochByMatch.set(matchId, (unpublishEpochByMatch.get(matchId) ?? 0) + 1);
}
let onlineHookInstalled = false;

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function backoffMs(failures: number): number {
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, failures - 1));
}

function ensureOnlineHook(): void {
  if (onlineHookInstalled || typeof window === 'undefined') return;
  onlineHookInstalled = true;
  window.addEventListener('online', () => {
    // Only entries holding unsent changes are re-flushed (D-L2);
    // a fresh connectivity event also re-arms parked retries.
    for (const [matchId, entry] of pending) {
      if (!entry.dirty) continue;
      // A genuine connectivity change is one of the two events
      // that may reset the failure count (Bug Hunt 4 A-F3) — the
      // other is a successful write.
      entry.failures = 0;
      entry.nextRetryAt = 0;
      entry.parkedAt = 0;
      void flushLiveMatch(matchId);
    }
    drainPendingLiveDeletes();
  });
}

// ---------------------------------------------------------------------------
// Persistent pending-delete queue (D-H3 / D-L1)
// ---------------------------------------------------------------------------

function readPendingDeletes(): PendingDelete[] {
  try {
    const raw = window.localStorage.getItem(PENDING_DELETES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as PendingDelete[];
    return Array.isArray(parsed) ? parsed.filter((d) => d && typeof d.matchId === 'string') : [];
  } catch {
    return [];
  }
}

function writePendingDeletes(list: PendingDelete[]): void {
  try {
    if (list.length === 0) window.localStorage.removeItem(PENDING_DELETES_KEY);
    else window.localStorage.setItem(PENDING_DELETES_KEY, JSON.stringify(list));
  } catch {
    // Storage unavailable: deletes fall back to best-effort in-memory.
  }
}

function queuePendingDelete(matchId: string, notBefore: number): void {
  if (typeof window === 'undefined') return;
  const list = readPendingDeletes().filter((d) => d.matchId !== matchId);
  list.push({ matchId, notBefore });
  writePendingDeletes(list);
}

/**
 * Bug hunt 3 D3-5: drop a queued pending delete for a match that
 * is being (re-)published. A completed match arms its own
 * self-delete for +30 min (D-L1); if the match then goes live
 * again (e.g. resumed for a Super Over) the armed delete used to
 * survive and fire mid-broadcast, removing the live doc while
 * the scorer's screen still showed ON AIR. Publishing a match
 * must cancel its pending delete; a later completed flush
 * re-arms it.
 */
function cancelPendingDelete(matchId: string): void {
  if (typeof window === 'undefined') return;
  const list = readPendingDeletes();
  if (list.some((d) => d.matchId === matchId)) {
    writePendingDeletes(list.filter((d) => d.matchId !== matchId));
  }
}

/**
 * Offline Phase 2 (2026-12-21): exported for the app-startup
 * drain — a pending delete queued offline used to wait for the
 * next publish/online-hook before anything retried it.
 */
export function drainPendingLiveDeletes(): void {
  if (typeof window === 'undefined') return;
  ensureOnlineHook();
  if (!checkFirebaseConfigured() || isOffline()) return;
  const now = Date.now();
  const due = readPendingDeletes().filter((d) => d.notBefore <= now);
  for (const d of due) {
    void (async () => {
      try {
        await deleteDoc(doc(firestore, COLLECTION, d.matchId));
        writePendingDeletes(readPendingDeletes().filter((x) => x.matchId !== d.matchId));
      } catch {
        // Still failing (offline / signed out): stays queued for the
        // next drain trigger.
      }
    })();
  }
}

// ---------------------------------------------------------------------------
// Publishing
// ---------------------------------------------------------------------------

/**
 * Deep-remove `undefined` values before writing. Firestore rejects
 * a document containing undefined ANYWHERE — the SDK throws
 * invalid-argument client-side, before any network traffic — and
 * this app's Firestore instance is created without
 * ignoreUndefinedProperties. The snapshot builder omits absent
 * optional fields itself; this boundary guard exists so no future
 * snapshot field can silently kill publishing again (2026-11-30:
 * an undefined dismissalText on the not-out batters blocked every
 * live write while the scorer's screen showed ON AIR).
 */
function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    // Bug Hunt 7 (2026-12-08): an undefined ELEMENT survives the
    // object-property guard below and Firestore rejects the whole
    // document for it — map it to null, exactly like the
    // SyncEngine sanitizer already does.
    return value.map((item) => (item === undefined ? null : stripUndefined(item))) as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[k] = stripUndefined(v);
    }
    return out as T;
  }
  return value;
}

/**
 * Phase 6 (2026-12-02) — delta publish. The full snapshot runs to
 * tens of KB (the ball-by-ball feed alone grows to its 400-entry
 * cap), yet a typical ball changes only a handful of top-level
 * fields. The service therefore remembers the last document it
 * SUCCESSFULLY wrote per match and, on later publishes, sends only
 * the changed top-level fields via updateDoc — always plus
 * `updatedAtMs`, whose freshness several consumers depend on (the
 * Phase-5 push route's 5-minute check, points-table freshness,
 * viewer staleness). A publish whose only difference is the clock
 * skips the Firestore write entirely and counts as a
 * success-without-write for publish health; the Phase-5 trigger
 * detector still receives the snapshot (a no-change snapshot
 * carries no transitions by definition, so this is safe). One
 * exception (Bug Hunt 4 A-F2): when the remembered document is
 * older than HEARTBEAT_REFRESH_MS the skip would let the server
 * timestamp age past the viewers' staleness cutoff during a long
 * idle stretch, so a one-field heartbeat write refreshes it.
 *
 * Correctness rests on one builder invariant, pinned by test:
 * buildLiveSnapshot always emits the SAME set of top-level keys
 * (fields are null, never absent), so an updateDoc delta can never
 * strand a stale removed field on the server. If updateDoc reports
 * the document missing (first publish after all, or the doc was
 * deleted behind the service's back — the completed-match
 * self-delete drain can do exactly that), the write falls back to
 * a full setDoc; the fallback is a success path, not an error.
 */
const lastWrittenByMatch = new Map<string, LiveMatchDocument>();
/** When the server document's existence was last proven for a
 * match (Bug Hunt 5 A5-9): any successful write proves it, as
 * does an existence check that finds the document. */
const lastExistenceCheckByMatch = new Map<string, number>();

function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The changed top-level fields of `next` relative to `prev`
 * (deep JSON equality), EXCLUDING `updatedAtMs` — the caller adds
 * it to every real write. Returns null when nothing else changed.
 * Exported for the Phase-6 delta tests.
 */
export function computeLiveDelta(
  prev: Record<string, unknown>,
  next: Record<string, unknown>,
): Record<string, unknown> | null {
  let delta: Record<string, unknown> | null = null;
  for (const key of Object.keys(next)) {
    if (key === 'updatedAtMs') continue;
    if (!jsonEqual(prev[key], next[key])) {
      if (!delta) delta = {};
      delta[key] = next[key];
    }
  }
  return delta;
}

function isNotFoundError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    String((error as { code: unknown }).code) === 'not-found'
  );
}

function isPermissionDeniedError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    String((error as { code: unknown }).code) === 'permission-denied'
  );
}

async function writeNow(
  matchId: string,
  entry: PendingEntry,
): Promise<{ ok: boolean; error?: unknown }> {
  const document = stripUndefined({
    ...entry.snapshot,
    ownerUid: entry.ownerUid,
    updatedAtMs: Date.now(),
  }) as LiveMatchDocument;
  const ref = doc(firestore, COLLECTION, matchId);
  const prev = lastWrittenByMatch.get(matchId);
  // A different owner than the remembered document can never
  // delta-write (the rules pin update to the existing owner), so
  // ownership changes take the full-write path too.
  const delta =
    prev && prev.ownerUid === document.ownerUid
      ? computeLiveDelta(
          prev as unknown as Record<string, unknown>,
          document as unknown as Record<string, unknown>,
        )
      : undefined;

  const markSent = (): void => {
    entry.lastSentAt = Date.now();
    lastSentByMatch.set(matchId, entry.lastSentAt);
    // A write that landed proves the document exists right now
    // (Bug Hunt 5 A5-9).
    lastExistenceCheckByMatch.set(matchId, entry.lastSentAt);
    // Bug Hunt 4 A-F4: an unpublish that landed mid-write owns the
    // aftermath — do not resurrect the delta baseline it clears.
    if (!offAirMatches.has(matchId)) {
      lastWrittenByMatch.set(matchId, document);
    }
  };

  if (delta === null) {
    // Bug Hunt 5 A5-9: nothing is going to be written, so nothing
    // would notice the document having been deleted behind the
    // service's back (console action, a stray drain) — the match
    // would sit missing while health reports ok until the
    // heartbeat's not-found fallback happened to restore it.
    // Verify existence at most once per
    // EXISTENCE_CHECK_INTERVAL_MS during such stretches; a
    // missing document is restored at once with the full write,
    // which also becomes the new delta baseline.
    if (prev && Date.now() - (lastExistenceCheckByMatch.get(matchId) ?? 0) >= EXISTENCE_CHECK_INTERVAL_MS) {
      try {
        const snap = await getDoc(ref);
        lastExistenceCheckByMatch.set(matchId, Date.now());
        if (!snap.exists()) {
          await setDoc(ref, document);
          markSent();
          return { ok: true };
        }
      } catch (error) {
        return { ok: false, error };
      }
    }
    // Nothing but the clock changed. Normally no Firestore write
    // at all — but when the remembered document is older than
    // HEARTBEAT_REFRESH_MS, the server's updatedAtMs is ageing
    // toward the viewers' 45-min hard-off while the match
    // sits idle (rain delay, long break): send a one-field
    // heartbeat write to refresh it (Bug Hunt 4 A-F2). A not-found
    // heartbeat (the doc was deleted behind our back) falls back
    // to the full write, exactly like the delta path; any other
    // failure is a real failure — health and backoff treat it so.
    if (prev && Date.now() - prev.updatedAtMs > HEARTBEAT_REFRESH_MS) {
      try {
        try {
          await updateDoc(ref, { updatedAtMs: document.updatedAtMs });
        } catch (error) {
          if (!isNotFoundError(error)) throw error;
          await setDoc(ref, document);
        }
        markSent();
        return { ok: true };
      } catch (error) {
        return { ok: false, error };
      }
    }
    // Fresh enough: skip the write entirely. Bookkeeping still
    // advances — health records a success and the throttle paces
    // off this flush — but the remembered document keeps its
    // original updatedAtMs, because that is what the server
    // actually holds.
    entry.lastSentAt = Date.now();
    lastSentByMatch.set(matchId, entry.lastSentAt);
    return { ok: true };
  }

  try {
    if (delta) {
      try {
        await updateDoc(
          ref,
          stripUndefined({ ...delta, updatedAtMs: document.updatedAtMs }),
        );
      } catch (error) {
        if (!isNotFoundError(error)) throw error;
        // The doc is gone (deleted behind our back): recreate it
        // with the full snapshot — a success path, not an error.
        await setDoc(ref, document);
      }
    } else {
      await setDoc(ref, document);
    }
    markSent();
    return { ok: true };
  } catch (error) {
    // Offline / rules / transient — stay pending for the next trigger.
    // lastWrittenByMatch is deliberately NOT updated: the next
    // attempt must diff against what the server actually holds.
    return { ok: false, error };
  }
}

function scheduleTimer(matchId: string, entry: PendingEntry, waitMs: number): void {
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    entry.timer = null;
    void flushLiveMatch(matchId);
  }, Math.max(0, waitMs));
}

function scheduleTrailing(matchId: string, entry: PendingEntry): void {
  if (entry.timer) return;
  const last = Math.max(entry.lastSentAt, lastSentByMatch.get(matchId) ?? 0);
  scheduleTimer(matchId, entry, MIN_INTERVAL_MS - (Date.now() - last));
}

// ---------------------------------------------------------------------------
// Publish health (Live improvement programme Phase 1, 2026-12-01)
// ---------------------------------------------------------------------------
//
// Publishing still swallows every error — scoring must never break
// because the broadcast failed — but the outcome is no longer
// invisible. The November 2026 incident (an undefined field made
// Firestore reject EVERY write for days while the scorer's screen
// showed ON AIR) is exactly what this exists to prevent: the last
// write outcome per match is recorded here and surfaced to the
// score screen, and while a broadcast is failing a bounded health
// retry keeps re-attempting the pending snapshot every
// HEALTH_RETRY_INTERVAL_MS — even when the scorer is not actively
// scoring (innings break, idle phone) and the D-H2 backoff has
// parked — until a write lands or the bound is reached.

export interface LivePublishHealth {
  state: 'ok' | 'failing';
  /** Epoch ms of the last successful write; null if none yet. */
  lastSuccessAt: number | null;
  /** Epoch ms of the last failed write; null if none yet. */
  lastFailureAt: number | null;
  /** Firebase error code of the last failure (e.g.
   * 'permission-denied'); null when the last write succeeded or
   * the error carried no code. */
  errorCode: string | null;
  /** Human-readable message of the last failure. */
  errorMessage: string | null;
  /** Consecutive failed write attempts in the current episode. */
  consecutiveFailures: number;
}

const HEALTH_RETRY_INTERVAL_MS = 10_000;
/** Health-driven re-arms per failure episode (~5 minutes of
 * retries after the backoff ladder parks). A fresh publish call
 * that fails starts a new episode with a fresh bound. */
const HEALTH_RETRY_MAX_ATTEMPTS = 30;

const healthByMatch = new Map<string, LivePublishHealth>();
const healthListeners = new Map<string, Set<(health: LivePublishHealth | null) => void>>();
const healthRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
const healthRetryAttempts = new Map<string, number>();

/** The last recorded publish outcome for a match (null = no write
 * attempted yet this session, or state was cleared). */
export function getLivePublishHealth(matchId: string): LivePublishHealth | null {
  return healthByMatch.get(matchId) ?? null;
}

/** Subscribe to publish-health changes for a match. The listener
 * fires immediately with the current value. Returns unsubscribe. */
export function subscribeLivePublishHealth(
  matchId: string,
  listener: (health: LivePublishHealth | null) => void,
): () => void {
  let set = healthListeners.get(matchId);
  if (!set) {
    set = new Set();
    healthListeners.set(matchId, set);
  }
  set.add(listener);
  listener(getLivePublishHealth(matchId));
  return () => {
    set.delete(listener);
    if (set.size === 0) healthListeners.delete(matchId);
  };
}

function notifyHealth(matchId: string): void {
  const set = healthListeners.get(matchId);
  if (!set) return;
  const health = getLivePublishHealth(matchId);
  for (const listener of [...set]) {
    try {
      listener(health);
    } catch {
      // A broken listener must never break publishing.
    }
  }
}

function stopHealthRetry(matchId: string): void {
  const timer = healthRetryTimers.get(matchId);
  if (timer) clearTimeout(timer);
  healthRetryTimers.delete(matchId);
  healthRetryAttempts.delete(matchId);
}

function scheduleHealthRetry(matchId: string): void {
  if (healthRetryTimers.has(matchId)) return;
  // Episode bound already exhausted: stay stopped until the
  // episode ends (success / off air / sign-out resets the counter).
  // Without this check every later backoff failure would quietly
  // re-schedule a health tick and the bound would never hold.
  if ((healthRetryAttempts.get(matchId) ?? 0) > HEALTH_RETRY_MAX_ATTEMPTS) return;
  const timer = setTimeout(() => {
    healthRetryTimers.delete(matchId);
    const health = healthByMatch.get(matchId);
    if (!health || health.state !== 'failing') return;
    const attempts = (healthRetryAttempts.get(matchId) ?? 0) + 1;
    healthRetryAttempts.set(matchId, attempts);
    if (attempts > HEALTH_RETRY_MAX_ATTEMPTS) {
      // Bounded: stop the health-driven (idle-time) retries for
      // this episode. The normal publish path is unaffected — the
      // next ball still attempts a write through publishLiveMatch,
      // and any success ends the episode and resets the counter.
      return;
    }
    const entry = pending.get(matchId);
    if (entry && entry.dirty && !entry.inFlight) {
      // Re-arm a parked entry and retry the pending snapshot now.
      // (The health re-arm is, with the 'online' hook and a
      // successful write, one of the only failure-count resets —
      // Bug Hunt 4 A-F3.)
      entry.failures = 0;
      entry.nextRetryAt = 0;
      entry.parkedAt = 0;
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      void flushLiveMatch(matchId);
    }
    // flushLiveMatch records the new outcome synchronously-ish;
    // if it is still failing its record call re-schedules, and if
    // the flush was a no-op (offline / no entry) keep the cadence
    // going from here.
    if (healthByMatch.get(matchId)?.state === 'failing' && !healthRetryTimers.has(matchId)) {
      scheduleHealthRetry(matchId);
    }
  }, HEALTH_RETRY_INTERVAL_MS);
  healthRetryTimers.set(matchId, timer);
}

function recordHealthSuccess(matchId: string): void {
  const prev = healthByMatch.get(matchId);
  healthByMatch.set(matchId, {
    state: 'ok',
    lastSuccessAt: Date.now(),
    lastFailureAt: prev?.lastFailureAt ?? null,
    errorCode: null,
    errorMessage: null,
    consecutiveFailures: 0,
  });
  stopHealthRetry(matchId);
  notifyHealth(matchId);
}

function recordHealthFailure(matchId: string, error: unknown): void {
  const prev = healthByMatch.get(matchId);
  const code =
    error !== null && typeof error === 'object' && 'code' in error
      ? String((error as { code: unknown }).code)
      : null;
  const message =
    error instanceof Error ? error.message : error != null ? String(error) : null;
  // A failure recorded while already failing continues the same
  // episode (retry bound keeps counting); a failure after a
  // success starts a fresh episode with a fresh bound.
  if (!prev || prev.state !== 'failing') {
    healthRetryAttempts.delete(matchId);
  }
  healthByMatch.set(matchId, {
    state: 'failing',
    lastSuccessAt: prev?.lastSuccessAt ?? null,
    lastFailureAt: Date.now(),
    errorCode: code,
    errorMessage: message,
    consecutiveFailures: (prev?.state === 'failing' ? prev.consecutiveFailures : 0) + 1,
  });
  notifyHealth(matchId);
  scheduleHealthRetry(matchId);
}

const LIVE_STARTED_AT_KEY_PREFIX = 'csp:liveStartedAt:';

/**
 * Live start stamp (2026-12-20, TAIMUR: show when live started).
 * firestore.rules hasOnly admits no liveStartedAtMs field yet, so
 * the existing `startedAt` string carries the broadcast start:
 * stamped on the first Go Live publish, preserved across updates,
 * heartbeat and app reopen via localStorage, reset by unpublish
 * (toggle off → on starts a fresh clock). A session with a delta
 * baseline but no stored stamp (co-scorer device) adopts the
 * baseline's stamp instead of overwriting it with a later one.
 */
function liveStartedAtFor(matchId: string): string {
  const key = LIVE_STARTED_AT_KEY_PREFIX + matchId;
  try {
    const stored = window.localStorage.getItem(key);
    if (stored && Number.isFinite(Date.parse(stored))) return stored;
  } catch {
    /* storage unavailable — fall through to baseline/now */
  }
  const baseline = lastWrittenByMatch.get(matchId)?.startedAt;
  const stamp =
    baseline && Number.isFinite(Date.parse(baseline)) ? baseline : new Date().toISOString();
  try {
    window.localStorage.setItem(key, stamp);
  } catch {
    /* best-effort */
  }
  return stamp;
}

function clearLiveStartedAt(matchId: string): void {
  try {
    window.localStorage.removeItem(LIVE_STARTED_AT_KEY_PREFIX + matchId);
  } catch {
    /* best-effort */
  }
}

/** Queue a snapshot for publishing (throttled). Never throws. */
export function publishLiveMatch(ownerUid: string, snapshot: LiveMatchSnapshot): void {
  if (!checkFirebaseConfigured()) return;
  ensureOnlineHook();
  // D3-5: cancel this match's armed self-delete BEFORE draining,
  // so a resumed broadcast can neither be deleted by the drain
  // below nor by the +30 min timer later.
  cancelPendingDelete(snapshot.matchId);
  drainPendingLiveDeletes();
  const matchId = snapshot.matchId;
  // A (re-)broadcast supersedes any earlier unpublish (A-F4).
  // Lifting the tombstone also bumps the unpublish epoch, so an
  // unpublish still awaiting an in-flight flush knows its
  // deferred cleanup has been superseded (Bug Hunt 5 A5-1).
  if (offAirMatches.delete(matchId)) bumpUnpublishEpoch(matchId);
  // Stamp the broadcast start over the builder's createdAt seed.
  snapshot = { ...snapshot, startedAt: liveStartedAtFor(matchId) };
  let entry = pending.get(matchId);
  if (!entry) {
    entry = {
      ownerUid,
      snapshot,
      lastSentAt: lastSentByMatch.get(matchId) ?? 0,
      failures: 0,
      nextRetryAt: 0,
      parkedAt: 0,
      dirty: true,
      timer: null,
      inFlight: false,
    };
    pending.set(matchId, entry);
  } else {
    entry.ownerUid = ownerUid;
    entry.snapshot = snapshot;
    entry.dirty = true;
    // Bug Hunt 4 A-F3: the failure count is deliberately NOT
    // reset here. The pre-fix code reset it on every publish
    // call, so during an outage each ball produced an immediate
    // write attempt and the backoff ladder (and MAX_FAILURES
    // parking) never engaged. Failures now reset only on a
    // successful write, an 'online' event, or the bounded
    // health re-arm.
  }
  if (entry.inFlight) return;
  // Bug Hunt 5 A5-5: a parked entry whose ladder and health
  // retries are both exhausted would otherwise never write again
  // on a stable connection — the Phase-1 contract ("a fresh
  // publish call that fails starts a new episode with a fresh
  // bound") died with the parking. Once the park is older than
  // the cooldown, this publish starts ONE fresh bounded episode;
  // inside the cooldown it only updates the pending snapshot.
  if (entry.parkedAt > 0) {
    if (Date.now() - entry.parkedAt >= PARK_RECOVERY_COOLDOWN_MS) {
      entry.failures = 0;
      entry.nextRetryAt = 0;
      entry.parkedAt = 0;
      // The new episode gets a fresh health-retry bound too.
      healthRetryAttempts.delete(matchId);
    } else {
      return;
    }
  }
  if (entry.failures > 0) {
    // Backoff in force (or parked): this publish only updates the
    // pending snapshot — the retry timer armed by the failure
    // path delivers it when the backoff expires. Re-arm that
    // timer if it is somehow missing; a parked entry has none on
    // purpose and waits for a re-arm event instead.
    if (entry.failures < MAX_FAILURES && !entry.timer && entry.nextRetryAt > Date.now()) {
      scheduleTimer(matchId, entry, entry.nextRetryAt - Date.now());
    }
    return;
  }
  if (Date.now() - entry.lastSentAt >= MIN_INTERVAL_MS) {
    void flushLiveMatch(matchId);
  } else {
    scheduleTrailing(matchId, entry);
  }
}

/**
 * In-flight flush promises by match (D3-4). flushLiveMatch
 * registers its run here so unpublishLiveMatch can sequence its
 * deleteDoc AFTER a mid-flight setDoc settles — otherwise the
 * delete could land first and the in-flight write would then
 * recreate the live doc with nothing left to remove it.
 */
const inFlightFlushes = new Map<string, Promise<void>>();

/** Send the latest pending snapshot for a match immediately. */
export async function flushLiveMatch(matchId: string): Promise<void> {
  const run = flushLiveMatchInner(matchId);
  inFlightFlushes.set(matchId, run);
  try {
    await run;
  } finally {
    if (inFlightFlushes.get(matchId) === run) {
      inFlightFlushes.delete(matchId);
    }
  }
}

async function flushLiveMatchInner(matchId: string): Promise<void> {
  const entry = pending.get(matchId);
  if (!entry || entry.inFlight || !checkFirebaseConfigured()) return;
  if (isOffline()) {
    // Don't burn retry attempts while known-offline; the 'online'
    // hook re-flushes dirty entries when connectivity returns.
    return;
  }
  // Bug Hunt 4 A-F3: the backoff schedule binds every flush, not
  // just timer-driven ones. A parked entry (MAX_FAILURES reached)
  // waits for a re-arm — the 'online' hook or the bounded health
  // retry — and both reset the failure count before flushing, so
  // they pass this gate; an ordinary call inside the backoff
  // window defers to the armed retry timer instead of attempting.
  if (entry.failures >= MAX_FAILURES) return;
  if (entry.failures > 0 && Date.now() < entry.nextRetryAt) {
    if (!entry.timer) scheduleTimer(matchId, entry, entry.nextRetryAt - Date.now());
    return;
  }
  entry.inFlight = true;
  const sentSnapshot = entry.snapshot;
  // Bug Hunt 7 (2026-12-08): bound the write. The 2026-12-07
  // outage class — a Firestore call whose promise never settles —
  // would otherwise hold inFlight forever: every later publish
  // early-returns, the health retry skips in-flight entries, and
  // unpublish waits on this flush indefinitely. On timeout the
  // flush completes as a failure, so the ordinary backoff / health
  // machinery below retries with the latest snapshot; the hung
  // write itself is idempotent (a keyed setDoc) if it ever lands.
  let writeTimer: ReturnType<typeof setTimeout> | undefined;
  const result = await Promise.race([
    writeNow(matchId, entry),
    new Promise<{ ok: boolean; error?: unknown }>((resolve) => {
      writeTimer = setTimeout(
        () => resolve({ ok: false, error: new Error('Live publish write timed out') }),
        WRITE_TIMEOUT_MS,
      );
    }),
  ]);
  if (writeTimer) clearTimeout(writeTimer);
  entry.inFlight = false;
  // Bug Hunt 4 A-F4: the broadcast was stopped while this write
  // was in flight. unpublishLiveMatch owns the aftermath (it
  // clears the baseline / health / notify state once this flush
  // settles) — record nothing, notify nothing, arm nothing here.
  if (offAirMatches.has(matchId)) return;
  if (!result.ok) {
    recordHealthFailure(matchId, result.error);
    entry.failures += 1;
    entry.nextRetryAt = Date.now() + backoffMs(entry.failures);
    if (entry.failures >= MAX_FAILURES) {
      // Park: wait for a re-arm (the 'online' hook, the bounded
      // health retry, or a fresh broadcast) instead of spinning
      // against a persistent rejection (D-H2). The park moment is
      // remembered: an ordinary publish long after it starts a
      // fresh bounded episode (Bug Hunt 5 A5-5).
      entry.parkedAt = Date.now();
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      return;
    }
    scheduleTimer(matchId, entry, backoffMs(entry.failures));
    return;
  }
  entry.failures = 0;
  entry.nextRetryAt = 0;
  entry.parkedAt = 0;
  recordHealthSuccess(matchId);
  // Phase 5 (2026-12-01): the snapshot actually landed — fan out
  // Web Push notifications for any transition it carries (broadcast
  // start / wicket / result). Fire-and-forget by contract:
  // LivePushService never throws and never blocks the flush.
  void notifyPublishedSnapshot(matchId, sentSnapshot);
  if (entry.snapshot !== sentSnapshot) {
    // A newer snapshot arrived while writing — trail it.
    scheduleTrailing(matchId, entry);
    return;
  }
  // Clean send with nothing newer pending: evict (D-L2). The
  // throttle timestamp survives in lastSentByMatch.
  if (entry.timer) clearTimeout(entry.timer);
  pending.delete(matchId);
  if (sentSnapshot.status === 'completed') {
    // D-L1: a finished match stays viewable briefly, then removes
    // itself through the persistent delete queue.
    queuePendingDelete(matchId, Date.now() + COMPLETED_RETAIN_MS);
  }
}

/**
 * Bug Hunt 6 BH6-57 fallback for a permission-denied unpublish
 * delete: when the signed-in caller is NOT the live document's
 * owner (a claim-holding co-scorer — the rules admit their create
 * and update but never their delete), retire the broadcast by
 * publishing one final snapshot with status 'completed' instead
 * of queueing a delete that can never succeed. Returns true when
 * the broadcast was retired (or the document is already gone) so
 * the caller may finish exactly as after a successful delete;
 * false when the caller IS the owner, the caller's or owner's
 * identity is unknown, the unpublish was superseded by a
 * re-broadcast (A5-1), or the fallback write also failed — in
 * every such case the caller keeps the D-H3 pending retry rather
 * than clearing state on a guess.
 */
async function tryRetireLiveMatchAsCompleted(
  matchId: string,
  lastWritten: LiveMatchDocument | undefined,
  epochAtStart: number,
): Promise<boolean> {
  const callerUid = auth?.currentUser?.uid ?? null;
  if (!callerUid) return false;
  const ref = doc(firestore, COLLECTION, matchId);
  let ownerUid = lastWritten?.ownerUid;
  if (!ownerUid) {
    // No local baseline (e.g. unpublish from a session that never
    // published this match): the document is public-read, so its
    // owner can still be learned before deciding whose delete was
    // denied.
    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) return true; // Already gone: nothing public to retire.
      ownerUid = (snap.data() as LiveMatchDocument).ownerUid;
    } catch {
      return false;
    }
  }
  if (!ownerUid || callerUid === ownerUid) return false;
  // A re-broadcast during the delete attempt supersedes this
  // unpublish (A5-1): never stamp 'completed' over the new
  // broadcast's live document.
  if (
    (unpublishEpochByMatch.get(matchId) ?? 0) !== epochAtStart ||
    !offAirMatches.has(matchId)
  ) {
    return false;
  }
  try {
    if (lastWritten) {
      await setDoc(
        ref,
        stripUndefined({ ...lastWritten, status: 'completed', updatedAtMs: Date.now() }),
      );
    } else {
      await updateDoc(ref, { status: 'completed', updatedAtMs: Date.now() });
    }
    return true;
  } catch {
    return false;
  }
}

/** Stop broadcasting: drop pending state and delete the public doc. */
export async function unpublishLiveMatch(matchId: string): Promise<void> {
  // Bug Hunt 4 A-F4: tombstone FIRST, clear state LAST. A publish
  // flush may be mid-write for this match; the pre-fix code
  // deleted the delta baseline and the health record up front,
  // and the flush's late markSent / recordHealthSuccess then
  // resurrected both. Now the tombstone makes the in-flight
  // flush's post-write bookkeeping a no-op, and the state is
  // cleared only after that flush has settled.
  offAirMatches.add(matchId);
  // Bug Hunt 5 A5-1: capture the epoch BEFORE the await below —
  // a re-broadcast during the await bumps it (publishLiveMatch
  // lifting the tombstone), which supersedes this unpublish.
  const epochAtStart = unpublishEpochByMatch.get(matchId) ?? 0;
  const entry = pending.get(matchId);
  if (entry?.timer) clearTimeout(entry.timer);
  pending.delete(matchId);
  // Phase 1 health: off air means no more health retries.
  stopHealthRetry(matchId);
  if (checkFirebaseConfigured()) {
    // D3-4: if a publish flush is mid-setDoc for this match, wait
    // for it to settle before deleting. The pending entry is
    // already dropped above, so the flush cannot start a NEW
    // write; awaiting its promise guarantees our deleteDoc is the
    // last write to the document.
    const inFlight = inFlightFlushes.get(matchId);
    if (inFlight) {
      await inFlight.catch(() => {});
    }
  }
  // A5-1: the match was re-broadcast while the flush settled —
  // the new broadcast owns the document and every piece of state
  // below. Running the cleanup now would delete the NEW
  // broadcast's document, wipe its notify state (a duplicate
  // start announcement) and clear its delta baseline.
  if (
    (unpublishEpochByMatch.get(matchId) ?? 0) !== epochAtStart ||
    !offAirMatches.has(matchId)
  ) {
    return;
  }
  // The flush has settled (or none was running): clear the state
  // that belongs to the finished broadcast, so a later broadcast
  // of the same match starts completely clean.
  // Bug Hunt 6 BH6-57: capture the delta baseline BEFORE it is
  // cleared below — if the delete turns out to be a co-scorer's
  // permission-denied, the baseline is the final snapshot the
  // fallback retires the broadcast with.
  const lastWritten = lastWrittenByMatch.get(matchId);
  // Toggle off resets the live-start clock (next Go Live re-stamps).
  clearLiveStartedAt(matchId);
  // Phase 5: the push fan-out's notified state — a later
  // re-broadcast announces fresh.
  resetLivePushNotifyState(matchId);
  // Phase 6: the document is being deleted — the delta baseline
  // must go with it, so a later broadcast starts from a full write.
  lastWrittenByMatch.delete(matchId);
  lastExistenceCheckByMatch.delete(matchId);
  // Phase 1: the recorded health outcome belongs to the finished
  // broadcast too.
  if (healthByMatch.delete(matchId)) notifyHealth(matchId);
  if (!checkFirebaseConfigured()) return;
  try {
    await deleteDoc(doc(firestore, COLLECTION, matchId));
    // A stale queued delete for this match (e.g. the completion
    // retention entry) is now moot — drop it.
    if (typeof window !== 'undefined') {
      writePendingDeletes(readPendingDeletes().filter((d) => d.matchId !== matchId));
    }
  } catch (error) {
    // Bug Hunt 6 BH6-57: a permission-denied delete by a caller
    // who is not the document's owner is a claim-holding
    // co-scorer, for whom delete can NEVER succeed — retire the
    // broadcast with a final 'completed' snapshot instead of
    // queueing a delete that would retry forever. A successful
    // fallback finishes exactly as a successful delete does,
    // including dropping any stale queued delete for the match.
    if (
      isPermissionDeniedError(error) &&
      (await tryRetireLiveMatchAsCompleted(matchId, lastWritten, epochAtStart))
    ) {
      if (typeof window !== 'undefined') {
        writePendingDeletes(readPendingDeletes().filter((d) => d.matchId !== matchId));
      }
      return;
    }
    // D-H3: not best-effort any more — queue the delete so a later
    // session/activity retries it instead of leaving the doc public.
    queuePendingDelete(matchId, 0);
  }
}

/**
 * Drop every pending snapshot and timer (sign-out / account switch,
 * D-M3). Queued snapshots carry the previous user's uid and must not
 * keep retrying under a dead or different session. The persistent
 * delete queue is intentionally kept: those deletes are still wanted
 * and will drain on the next signed-in activity.
 */
export function clearLivePublishState(): void {
  for (const entry of pending.values()) {
    if (entry.timer) clearTimeout(entry.timer);
  }
  pending.clear();
  // A-F4 tombstones belong to the signed-out session too.
  offAirMatches.clear();
  unpublishEpochByMatch.clear();
  // Phase 6: delta baselines belong to the signed-out session too
  // (they carry that owner's uid) — the next session full-writes.
  lastWrittenByMatch.clear();
  lastExistenceCheckByMatch.clear();
  // Phase 1 health: the recorded outcomes belong to the signed-out
  // session — drop them and every health retry with the rest.
  for (const matchId of [...healthRetryTimers.keys()]) {
    stopHealthRetry(matchId);
  }
  const hadHealth = [...healthByMatch.keys()];
  healthByMatch.clear();
  for (const matchId of hadHealth) notifyHealth(matchId);
  // Phase 5: notified state carries this session's snapshots —
  // drop it with the rest of the publish state.
  resetLivePushNotifyState();
}
