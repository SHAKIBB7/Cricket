/**
 * LivePresenceService — viewer presence for Live Spectating
 * (Live improvement programme Phase 1, 2026-12-01).
 *
 * Every viewer of /live/{matchId} registers a tiny heartbeat
 * document at live_matches/{matchId}/viewers/{anonId} whose ONLY
 * field is `ts` (epoch ms). The anon id is random per tab session
 * (sessionStorage), so the count approximates "people watching
 * right now" — tabs, not humans, and the scorer's own preview
 * counts too (deliberately simple; see the Phase 1 report).
 *
 * Design constraints, same as the rest of the live stack:
 * - Presence must NEVER break the broadcast page: every write and
 *   subscription is wrapped, failures are swallowed silently.
 * - Viewers who vanish without a cleanup write (phone died, tab
 *   killed) age out by staleness: a heartbeat counts for
 *   VIEWER_STALE_MS after it was written.
 * - When Firebase is not configured the service is a complete
 *   no-op and counts stay null (the UI hides the chip).
 */

import { useEffect, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
} from 'firebase/firestore';
import { checkFirebaseConfigured, firestore } from '../auth/firebase';

const COLLECTION = 'live_matches';
const VIEWERS_SUBCOLLECTION = 'viewers';
const VIEWER_ID_KEY = 'csp:liveViewerId';

/** Heartbeat write cadence while a broadcast page is open. */
export const VIEWER_HEARTBEAT_MS = 25_000;
/** A heartbeat counts as "watching" for this long after its ts. */
export const VIEWER_STALE_MS = 90_000;
/** Bug Hunt 5 (C5-1): a heartbeat stamped further than this far
 * ahead of the viewer's clock is not a plausible clock skew — it
 * is a forged far-future ts (the rules allow up to +900 s). Such
 * docs are excluded from the count entirely instead of being
 * clamped to `now`: under the old clamp a +900 s doc counted
 * continuously for ~15 minutes (age held at 0 until real time
 * caught up) and, ordered ts-desc, occupied the bounded window
 * ahead of every honest heartbeat. With the exclusion, a forged
 * doc buys its writer no more presence than an honest heartbeat
 * would — it must be re-written to stay counted, like a real
 * viewer's. */
export const MAX_FUTURE_SKEW_MS = 120_000;
/** Local re-count cadence so counts decay even when no new
 * snapshot event arrives (a departed viewer's doc never changes
 * again, so onSnapshot alone would freeze the count). */
const RECOUNT_MS = 15_000;
/** Bug Hunt 4 (D-MED-2, client half): the count listener is
 * bounded to the newest MAX_COUNTED_VIEWERS heartbeat docs. The
 * viewers subcollection is public-write by design, so a flood of
 * forged viewer docs would otherwise be delivered in full to
 * every watching client on every change, amplifying Firestore
 * read cost without bound. The displayed count therefore caps at
 * this many simultaneous viewers — far above any real audience
 * for a local broadcast. (The write-flood vector itself is a
 * rules / platform matter, handled outside this service.) */
export const MAX_COUNTED_VIEWERS = 200;

/**
 * Pure staleness count (unit-tested): how many heartbeat docs are
 * fresh at `now`. A ts modestly ahead of the viewer's clock (a
 * fast-clock device, up to MAX_FUTURE_SKEW_MS) is clamped to
 * `now` — the same D-M1 future-timestamp clamp the watch service
 * applies — and ages out from the clamped value like any other
 * heartbeat once writes stop. A ts further ahead than that is
 * excluded outright (Bug Hunt 5, C5-1): it is not a clock skew
 * but a forgery, and clamping it would let it pin a phantom
 * viewer for its whole lead time.
 */
export function countActiveViewers(docs: readonly { ts?: unknown }[], now: number): number {
  let count = 0;
  for (const d of docs) {
    if (typeof d.ts !== 'number' || !Number.isFinite(d.ts)) continue;
    if (d.ts - now > MAX_FUTURE_SKEW_MS) continue;
    const age = now - Math.min(d.ts, now);
    if (age >= 0 && age < VIEWER_STALE_MS) count += 1;
  }
  return count;
}

function randomViewerId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // fall through to the manual id
  }
  return `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

let memoryViewerId: string | null = null;

/** This tab session's anonymous viewer id (stable across the
 * page's lifetime and across in-session navigations). */
export function getViewerId(): string {
  if (memoryViewerId) return memoryViewerId;
  try {
    const saved = window.sessionStorage.getItem(VIEWER_ID_KEY);
    if (saved) {
      memoryViewerId = saved;
      return saved;
    }
    const fresh = randomViewerId();
    window.sessionStorage.setItem(VIEWER_ID_KEY, fresh);
    memoryViewerId = fresh;
    return fresh;
  } catch {
    memoryViewerId = randomViewerId();
    return memoryViewerId;
  }
}

/**
 * Register this tab as a viewer of the match: heartbeat now and
 * every VIEWER_HEARTBEAT_MS, best-effort delete on pagehide /
 * beforeunload and on stop(). Returns the stop function. Never
 * throws; a failed heartbeat is simply skipped (the next tick or
 * the staleness window absorbs it).
 */
export function registerViewerPresence(matchId: string): () => void {
  if (!checkFirebaseConfigured() || typeof window === 'undefined') return () => {};
  const viewerId = getViewerId();
  const ref = doc(firestore, COLLECTION, matchId, VIEWERS_SUBCOLLECTION, viewerId);
  let stopped = false;

  const beat = (): void => {
    if (stopped) return;
    void setDoc(ref, { ts: Date.now() }).catch(() => {
      // Presence is decorative — a rejected write must never
      // surface on the broadcast page.
    });
  };
  const remove = (): void => {
    void deleteDoc(ref).catch(() => {
      // Best effort only; staleness handles the rest.
    });
  };

  beat();
  const interval = setInterval(beat, VIEWER_HEARTBEAT_MS);
  const onHide = (): void => remove();
  window.addEventListener('pagehide', onHide);
  window.addEventListener('beforeunload', onHide);

  return () => {
    stopped = true;
    clearInterval(interval);
    window.removeEventListener('pagehide', onHide);
    window.removeEventListener('beforeunload', onHide);
    remove();
  };
}

/**
 * Subscribe to the live viewer count for a match. The callback
 * receives null when presence is unavailable (Firebase
 * unconfigured / subscription error) so the UI can hide the chip
 * instead of showing a wrong zero. A listener error is terminal:
 * null is reported once and the local re-count stops with it.
 */
export function subscribeViewerCount(
  matchId: string,
  onCount: (count: number | null) => void,
): () => void {
  if (!checkFirebaseConfigured()) {
    onCount(null);
    return () => {};
  }
  let lastDocs: { ts?: unknown }[] = [];
  let stopped = false;
  // Bug Hunt 4 (C-LOW-1): a Firestore onSnapshot error is terminal
  // — the listener never delivers again. Once errored, the local
  // re-count must stop too: it would otherwise keep recomputing
  // from the frozen lastDocs and overwrite the reported null with
  // a stale count on the next tick, resurrecting a chip the error
  // had correctly hidden.
  let errored = false;
  const recount = setInterval(() => {
    if (!stopped && !errored) onCount(countActiveViewers(lastDocs, Date.now()));
  }, RECOUNT_MS);
  const viewersQuery = query(
    collection(firestore, COLLECTION, matchId, VIEWERS_SUBCOLLECTION),
    orderBy('ts', 'desc'),
    limit(MAX_COUNTED_VIEWERS),
  );
  const unsub = onSnapshot(
    viewersQuery,
    (snap) => {
      if (stopped || errored) return;
      // Newest-first from the bounded query; the slice keeps the
      // cap a local invariant even if a backend ever returned
      // more docs than the limit asked for.
      lastDocs = snap.docs
        .slice(0, MAX_COUNTED_VIEWERS)
        .map((d) => d.data() as { ts?: unknown });
      onCount(countActiveViewers(lastDocs, Date.now()));
    },
    () => {
      errored = true;
      clearInterval(recount);
      if (!stopped) onCount(null);
    },
  );
  return () => {
    stopped = true;
    clearInterval(recount);
    unsub();
  };
}

/**
 * React hook: the live viewer count for a match, or null while
 * unknown/unavailable. With `register` (the broadcast page) this
 * tab also heartbeats its own presence; without it (Home cards)
 * the hook is count-only.
 */
export function useLiveViewerCount(
  matchId: string | null,
  options?: { register?: boolean },
): number | null {
  const register = options?.register === true;
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    if (!matchId) {
      setCount(null);
      return;
    }
    setCount(null);
    const stopPresence = register ? registerViewerPresence(matchId) : null;
    const unsub = subscribeViewerCount(matchId, setCount);
    return () => {
      unsub();
      stopPresence?.();
    };
  }, [matchId, register]);

  return count;
}
