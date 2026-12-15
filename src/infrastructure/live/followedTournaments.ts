/**
 * followedTournaments — device-local followed tournaments
 * (Tournament Centre Phase 2, 2026-12-13).
 *
 * Mirrors the followed-teams pattern (LivePushService
 * readFollowedTeams / setTeamFollowed): the list lives in
 * localStorage, the first render is always empty
 * (hydration-safe), and the stored list loads in an effect.
 * Each entry carries the tournamentId plus a name snapshot so
 * the Home card can render instantly before the public
 * snapshot document arrives.
 *
 * No server cost and no push topics yet — notifications are
 * Phase 3; this store is the seam they will build on.
 *
 * Only client components import this file (it carries a React
 * hook, like livePushHooks).
 */

import { useEffect, useRef, useState } from 'react';

export interface FollowedTournament {
  id: string;
  name: string;
}

const FOLLOWED_TOURNAMENTS_KEY = 'csp:followedTournaments';
/** Same-tab sync: every hook instance re-reads on this event. */
const CHANGED_EVENT = 'csp:followed-tournaments-changed';
/** Home reads one snapshot doc per followed tournament; the cap
 * keeps that fan-out (and the card list) sane. */
export const MAX_FOLLOWED_TOURNAMENTS = 20;

export function parseFollowedTournaments(raw: string | null): FollowedTournament[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: FollowedTournament[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const { id, name } = entry as { id?: unknown; name?: unknown };
      if (typeof id !== 'string' || id.length === 0 || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, name: typeof name === 'string' && name ? name : id });
      if (out.length >= MAX_FOLLOWED_TOURNAMENTS) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function readFollowedTournaments(): FollowedTournament[] {
  try {
    return parseFollowedTournaments(window.localStorage.getItem(FOLLOWED_TOURNAMENTS_KEY));
  } catch {
    return [];
  }
}

function persistFollowedTournaments(list: FollowedTournament[]): FollowedTournament[] {
  try {
    if (list.length === 0) window.localStorage.removeItem(FOLLOWED_TOURNAMENTS_KEY);
    else window.localStorage.setItem(FOLLOWED_TOURNAMENTS_KEY, JSON.stringify(list));
  } catch {
    // Private mode / quota: report what storage actually holds
    // so the UI never shows a follow that was never recorded
    // (the C5-6 lesson from followed teams).
    return readFollowedTournaments();
  }
  try {
    window.dispatchEvent(new Event(CHANGED_EVENT));
  } catch {
    /* non-DOM environment — same-tab sync simply does not fire */
  }
  return list;
}

/**
 * Toggle one tournament's follow state. Returns the EFFECTIVE
 * persisted list. Following beyond the cap is a no-op that
 * returns the current list unchanged.
 */
export function setTournamentFollowed(
  entry: FollowedTournament,
  followed: boolean,
): FollowedTournament[] {
  const current = readFollowedTournaments();
  if (followed) {
    if (current.some((t) => t.id === entry.id)) {
      // Refresh the name snapshot in place.
      return persistFollowedTournaments(
        current.map((t) => (t.id === entry.id ? { id: t.id, name: entry.name || t.name } : t)),
      );
    }
    if (current.length >= MAX_FOLLOWED_TOURNAMENTS) return current;
    return persistFollowedTournaments([...current, { id: entry.id, name: entry.name || entry.id }]);
  }
  return persistFollowedTournaments(current.filter((t) => t.id !== entry.id));
}

export interface FollowedTournamentsState {
  followed: FollowedTournament[];
  isFollowing: (id: string) => boolean;
  /** Bug Hunt 8 T12: 'cap' when the follow was refused at the
   * limit, so the UI can tell the user instead of silently
   * doing nothing. */
  toggleFollow: (entry: FollowedTournament) => 'followed' | 'unfollowed' | 'cap';
}

/**
 * Local followed-tournaments state. First render is always
 * empty (hydration-safe); the stored list loads in an effect
 * and stays in sync across hook instances (same-tab custom
 * event) and across tabs (storage event).
 */
export function useFollowedTournaments(): FollowedTournamentsState {
  const [followed, setFollowed] = useState<FollowedTournament[]>([]);
  // Synchronous source of truth for toggles (C-LOW-2 lesson:
  // rapid taps inside one React batch must compose).
  const followedRef = useRef<FollowedTournament[]>([]);

  useEffect(() => {
    const sync = () => {
      const stored = readFollowedTournaments();
      followedRef.current = stored;
      setFollowed(stored);
    };
    sync();
    const onStorage = (e: StorageEvent) => {
      if (e.key === FOLLOWED_TOURNAMENTS_KEY || e.key === null) sync();
    };
    window.addEventListener(CHANGED_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(CHANGED_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const toggleFollow = (
    entry: FollowedTournament,
  ): 'followed' | 'unfollowed' | 'cap' => {
    const nowFollowed = !followedRef.current.some((t) => t.id === entry.id);
    const effective = setTournamentFollowed(entry, nowFollowed);
    followedRef.current = effective;
    setFollowed(effective);
    if (!nowFollowed) return 'unfollowed';
    return effective.some((t) => t.id === entry.id) ? 'followed' : 'cap';
  };

  return {
    followed,
    isFollowing: (id: string) => followed.some((t) => t.id === id),
    toggleFollow,
  };
}
