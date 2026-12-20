/**
 * LiveWatchService — viewer-side realtime subscriptions for Live
 * Spectating (2026-11-25). Public read: no sign-in required (the
 * firestore.rules allow read on live_matches to everyone).
 *
 * The live list query ranges on the single field `updatedAtMs`
 * (newest first), so it needs no composite index; the status
 * filter happens client-side. The range window is the widest
 * freshness cap, so abandoned docs can never crowd genuinely
 * live matches out of the limit-50 result set (2026-12-20).
 *
 * When Firebase is not configured, subscribers immediately receive
 * the empty state and a no-op unsubscribe.
 */

import { collection, doc, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { checkFirebaseConfigured, firestore } from '../auth/firebase';
import {
  DISCOVERY_LIMIT,
  normalizeDiscoveryList,
  normalizeLiveTournament,
} from '@/domain/live/tournamentDiscovery';
import type { LiveMatchDocument, LiveTournamentDocument } from '@/domain/live/types';
import { normalizeLiveMatch } from '@/domain/live/normalizeLiveMatch';
import { LIVE_MAX_CAP_MS } from '@/domain/live/liveFreshness';

const COLLECTION = 'live_matches';

/** @deprecated Flat 6h staleness, replaced 2026-12-20 by the
 * tiered freshness rules in domain/live/liveFreshness (45 min
 * paused, overs-based cap). Kept only so older imports compile;
 * value is now the widest cap. */
export const LIVE_STALE_AFTER_MS = LIVE_MAX_CAP_MS;

export function subscribeLiveMatches(
  onData: (docs: LiveMatchDocument[]) => void,
): () => void {
  if (!checkFirebaseConfigured()) {
    onData([]);
    return () => {};
  }
  const q = query(
    collection(firestore, COLLECTION),
    where('updatedAtMs', '>', Date.now() - LIVE_MAX_CAP_MS),
    orderBy('updatedAtMs', 'desc'),
    limit(50),
  );
  return onSnapshot(
    q,
    (snap) => {
      // Bug hunt 2026-11-26 D-M1 (client side): a forged updatedAtMs
      // in the future would otherwise pin a fake doc atop the sorted
      // list and defeat every staleness age-out (now - future < 0).
      // Clamp to the viewer's clock on the way in.
      const now = Date.now();
      // C: deep-normalize — rules validate top level only.
      const docs = snap.docs
        .map((d) => normalizeLiveMatch(d.data() as LiveMatchDocument, now))
        .filter((d): d is LiveMatchDocument => d !== null)
        // Status filter client-side (the query ranges on
        // updatedAtMs only): completed docs inside the window are
        // not live-list material.
        .filter((d) => d.status === 'live');
      docs.sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0));
      onData(docs);
    },
    () => onData([]),
  );
}

/**
 * Phase 6 (2026-12-02) — every published doc of ONE tournament,
 * for the tournament hub page. Snapshots carry no tournamentId;
 * `tournamentName` is the only tournament key on the document, so
 * the hub is keyed by the exact name string. The query filters on
 * that single field only — no composite index — and returns live
 * AND recently completed docs together; the hub splits them by
 * status client-side (completed docs disappear on their own via
 * the publisher's +30 min self-delete, which is exactly the
 * "recent results" window).
 */
export function subscribeLiveMatchesByTournament(
  tournamentName: string,
  onData: (docs: LiveMatchDocument[]) => void,
): () => void {
  if (!checkFirebaseConfigured()) {
    onData([]);
    return () => {};
  }
  const q = query(
    collection(firestore, COLLECTION),
    where('tournamentName', '==', tournamentName),
    limit(50),
  );
  return onSnapshot(
    q,
    (snap) => {
      // Same future-timestamp clamp as the other subscriptions
      // (D-M1): ordering and staleness must not be defeatable by a
      // forged updatedAtMs.
      const now = Date.now();
      // C: deep-normalize — rules validate top level only.
      const docs = snap.docs
        .map((d) => normalizeLiveMatch(d.data() as LiveMatchDocument, now))
        .filter((d): d is LiveMatchDocument => d !== null);
      docs.sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0));
      onData(docs);
    },
    () => onData([]),
  );
}

export function subscribeLiveMatch(
  matchId: string,
  onData: (docData: LiveMatchDocument | null) => void,
): () => void {
  if (!checkFirebaseConfigured()) {
    onData(null);
    return () => {};
  }
  return onSnapshot(
    doc(firestore, COLLECTION, matchId),
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      // Bug hunt 2026-11-26 D-M1, extended to the single-doc
      // subscription (Live Pro bug hunt L2): the same future-
      // timestamp clamp the list query applies — an updatedAtMs
      // ahead of the viewer's clock would otherwise defeat the
      // broadcast page's staleness age-out (now - future < 0).
      const data = snap.data() as LiveMatchDocument;
      onData(normalizeLiveMatch(data, Date.now()));
    },
    () => onData(null),
  );
}

/**
 * Tournament Centre Phase 1 (2026-12-13): subscribe to the public
 * tournament snapshot at live_tournaments/{tournamentId}. Calls
 * back with null when the document does not exist (never
 * published, switched off, or rules not yet deployed) so the
 * Centre page can fall back to the name-keyed hub behaviour.
 */
export function subscribeLiveTournament(
  tournamentId: string,
  onData: (docData: LiveTournamentDocument | null) => void,
): () => void {
  if (!checkFirebaseConfigured()) {
    onData(null);
    return () => {};
  }
  return onSnapshot(
    doc(firestore, 'live_tournaments', tournamentId),
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      const data = snap.data() as LiveTournamentDocument;
      // Defensive shape (2026-12-14 audit): a forged doc missing
      // standings/leaders must not blank the Centre page.
      onData(normalizeLiveTournament(data, Date.now()));
    },
    () => onData(null),
  );
}

/**
 * Tournament Discovery (2026-12-14): every public tournament,
 * most recently updated first, for the /live/tournaments page.
 * The rules allow public read on live_tournaments, so no
 * sign-in is needed. Ordering is on the single field
 * updatedAtMs (automatic index, no composite) and the query is
 * bounded at DISCOVERY_LIMIT documents for Spark safety;
 * normalizeDiscoveryList re-sorts after clamping forged future
 * timestamps and drops malformed docs.
 */
export function subscribePublicTournaments(
  onData: (docs: LiveTournamentDocument[]) => void,
): () => void {
  if (!checkFirebaseConfigured()) {
    onData([]);
    return () => {};
  }
  const q = query(
    collection(firestore, 'live_tournaments'),
    orderBy('updatedAtMs', 'desc'),
    limit(DISCOVERY_LIMIT),
  );
  return onSnapshot(
    q,
    (snap) => {
      const docs = snap.docs.map((d) => d.data() as LiveTournamentDocument);
      onData(normalizeDiscoveryList(docs, Date.now()));
    },
    () => onData([]),
  );
}
