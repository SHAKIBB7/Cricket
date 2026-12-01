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
import { collection, deleteDoc, doc, onSnapshot, setDoc } from 'firebase/firestore';
import { checkFirebaseConfigured, firestore } from '../auth/firebase';

const COLLECTION = 'live_matches';
const VIEWERS_SUBCOLLECTION = 'viewers';
const VIEWER_ID_KEY = 'csp:liveViewerId';

/** Heartbeat write cadence while a broadcast page is open. */
export const VIEWER_HEARTBEAT_MS = 25_000;
/** A heartbeat counts as "watching" for this long after its ts. */
export const VIEWER_STALE_MS = 90_000;
/** Local re-count cadence so counts decay even when no new
 * snapshot event arrives (a departed viewer's doc never changes
 * again, so onSnapshot alone would freeze the count). */
const RECOUNT_MS = 15_000;

/**
 * Pure staleness count (unit-tested): how many heartbeat docs are
 * fresh at `now`. A ts ahead of the viewer's clock (a fast-clock
 * device) is clamped to `now` — the same D-M1 future-timestamp
 * clamp the watch service applies — so a forged far-future ts
 * cannot pin a phantom viewer forever: it ages out from the
 * clamped value like any other heartbeat once writes stop.
 */
export function countActiveViewers(docs: readonly { ts?: unknown }[], now: number): number {
  let count = 0;
  for (const d of docs) {
    if (typeof d.ts !== 'number' || !Number.isFinite(d.ts)) continue;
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
 * instead of showing a wrong zero.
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
  const unsub = onSnapshot(
    collection(firestore, COLLECTION, matchId, VIEWERS_SUBCOLLECTION),
    (snap) => {
      lastDocs = snap.docs.map((d) => d.data() as { ts?: unknown });
      if (!stopped) onCount(countActiveViewers(lastDocs, Date.now()));
    },
    () => {
      if (!stopped) onCount(null);
    },
  );
  const recount = setInterval(() => {
    if (!stopped) onCount(countActiveViewers(lastDocs, Date.now()));
  }, RECOUNT_MS);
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
