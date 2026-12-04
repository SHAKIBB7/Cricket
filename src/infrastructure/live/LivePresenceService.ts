/**
 * LivePresenceService — viewer presence for Live Spectating
 * (Live improvement programme Phase 1, 2026-12-01; cost shape
 * fixed in Phase 5.1b, 2026-12-04 — see PHASE5_BLAZE_COST_MODEL).
 *
 * Every viewer of /live/{matchId} registers a tiny heartbeat
 * document at live_matches/{matchId}/viewers/{anonId} whose ONLY
 * field is `ts` (epoch ms). The anon id is random per tab session
 * (sessionStorage), so the count approximates "people watching
 * right now" — tabs, not humans, and the scorer's own preview
 * counts too (deliberately simple; see the Phase 1 report).
 *
 * How the count is produced (Phase 5.1b): POLLED, not streamed.
 * The original design streamed every heartbeat to every other
 * viewer's onSnapshot listener, so Firestore reads grew with the
 * SQUARE of the audience (≈ 432 × N² per match — the cost model
 * showed Spark's daily read cap dying at ~10 concurrent viewers).
 * Now each client polls a server-side count() aggregation every
 * VIEWER_COUNT_POLL_MS. Aggregation queries are billed at roughly
 * 1 read per 1,000 index entries scanned, so one poll costs ~1
 * read regardless of how many viewers are being counted — total
 * presence read cost is linear in the number of POLLING clients,
 * not quadratic in heartbeats. The displayed count may lag real
 * arrivals/departures by up to one poll interval; that is an
 * acceptable trade for a viewer counter.
 *
 * Design constraints, same as the rest of the live stack:
 * - Presence must NEVER break the broadcast page: every write and
 *   poll is wrapped, failures are swallowed silently.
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
  getCountFromServer,
  query,
  setDoc,
  where,
} from 'firebase/firestore';
import { checkFirebaseConfigured, firestore } from '../auth/firebase';

const COLLECTION = 'live_matches';
const VIEWERS_SUBCOLLECTION = 'viewers';
const VIEWER_ID_KEY = 'csp:liveViewerId';

/** Heartbeat write cadence while a broadcast page is open.
 * Phase 5.1b: slowed from 25 s to 60 s — heartbeat writes per
 * viewer per 3 h match fall from 432 to 180. */
export const VIEWER_HEARTBEAT_MS = 60_000;
/** A heartbeat counts as "watching" for this long after its ts.
 * Phase 5.1b: widened from 90 s alongside the slower heartbeat.
 * The old pair (90 s window / 25 s beat) tolerated ≈ 3.6 missed
 * beats before a viewer dropped out of the count; 180 s at a
 * 60 s cadence tolerates 3 full missed beats, which keeps the
 * displayed count from flickering between beats while a viewer
 * is still present (one lost/delayed heartbeat write must not
 * make a real viewer vanish and reappear). */
export const VIEWER_STALE_MS = 180_000;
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
 * viewer's. Phase 5.1b: the exclusion is now enforced by the
 * count query's upper bound (see viewerCountWindow). */
export const MAX_FUTURE_SKEW_MS = 120_000;
/** Phase 5.1b: how often each client re-polls the server count.
 * The displayed count can lag reality by up to this long. */
export const VIEWER_COUNT_POLL_MS = 30_000;

/**
 * The admission window for the viewer count at time `now`, as
 * Firestore query bounds on `ts`: a heartbeat doc is counted iff
 * `afterExclusive < ts <= upToInclusive`. This is exactly the
 * admission the old client-side staleness count applied:
 * - lower bound EXCLUSIVE: a doc whose age is exactly
 *   VIEWER_STALE_MS has aged out (age < VIEWER_STALE_MS counts);
 * - upper bound INCLUSIVE at now + MAX_FUTURE_SKEW_MS: a doc
 *   stamped modestly ahead (an honest fast clock) counts, while
 *   anything further ahead is a forgery and is excluded (BH5
 *   C5-1) — it enters the window only when real time catches up
 *   to within the skew bound, and ages out VIEWER_STALE_MS after
 *   its stamp, exactly like an honest heartbeat.
 * Both bounds are range filters on the single `ts` field, so the
 * count query needs no composite index.
 */
export function viewerCountWindow(now: number): {
  afterExclusive: number;
  upToInclusive: number;
} {
  return {
    afterExclusive: now - VIEWER_STALE_MS,
    upToInclusive: now + MAX_FUTURE_SKEW_MS,
  };
}

/**
 * One polled server count of the viewers of a match whose
 * heartbeats fall inside the admission window at `now`. Returns
 * null when Firebase is unconfigured or the query fails, so the
 * UI can hide the chip instead of showing a wrong zero. The count
 * is EXACT — the old 200-doc streaming bound (Bug Hunt 4 D-MED-2)
 * is gone, because an aggregation reads no documents: billing is
 * ~1 read per 1,000 index entries scanned, independent of the
 * number of viewers counted.
 */
export async function fetchViewerCount(
  matchId: string,
  now: number = Date.now(),
): Promise<number | null> {
  if (!checkFirebaseConfigured()) return null;
  try {
    const { afterExclusive, upToInclusive } = viewerCountWindow(now);
    const viewersQuery = query(
      collection(firestore, COLLECTION, matchId, VIEWERS_SUBCOLLECTION),
      where('ts', '>', afterExclusive),
      where('ts', '<=', upToInclusive),
    );
    const snap = await getCountFromServer(viewersQuery);
    return snap.data().count;
  } catch {
    // Presence is decorative — a failed poll must never surface
    // on the broadcast page; the next poll may still succeed.
    return null;
  }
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
 * Subscribe to the live viewer count for a match (Phase 5.1b:
 * a POLL, not a listener — see the header). The callback receives
 * the server count immediately and then every
 * VIEWER_COUNT_POLL_MS; it receives null when presence is
 * unavailable (Firebase unconfigured / a poll failed) so the UI
 * can hide the chip instead of showing a wrong zero. Unlike the
 * old streaming listener, a failed poll is NOT terminal: the
 * next poll delivers a fresh server count if it succeeds (the
 * value is re-fetched, never a resurrected stale one). The
 * returned function stops polling; a poll already in flight is
 * discarded.
 */
export function subscribeViewerCount(
  matchId: string,
  onCount: (count: number | null) => void,
): () => void {
  if (!checkFirebaseConfigured()) {
    onCount(null);
    return () => {};
  }
  let stopped = false;
  const poll = (): void => {
    void fetchViewerCount(matchId).then((count) => {
      if (!stopped) onCount(count);
    });
  };
  poll();
  const interval = setInterval(poll, VIEWER_COUNT_POLL_MS);
  return () => {
    stopped = true;
    clearInterval(interval);
  };
}

/**
 * React hook: the live viewer count for a match, or null while
 * unknown/unavailable. With `register` (the broadcast page) this
 * tab also heartbeats its own presence; without it (Home cards,
 * tournament hub) the hook is count-only — those clients poll the
 * count but never write heartbeats.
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
