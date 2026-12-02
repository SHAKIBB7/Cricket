/**
 * livePushHooks — React hooks over LivePushService (Live
 * improvement programme Phase 5, 2026-12-01).
 *
 * Split from LivePushService on purpose: the service is imported
 * by LivePublishService, whose module graph reaches server code
 * (the PDF export route), and React hooks must never enter that
 * graph. Only client components import this file.
 */

import { useEffect, useRef, useState } from 'react';
import {
  addTopics,
  currentPushSupport,
  getOwnTopics,
  matchTopic,
  readFollowedTeams,
  removeTopics,
  setTeamFollowed,
  type PushSupport,
} from './LivePushService';

export interface MatchNotifyState {
  /** 'pending' until the (async) support check resolves. */
  support: PushSupport | 'pending';
  subscribed: boolean;
  busy: boolean;
  /** True once the user has been refused permission this session. */
  permissionDenied: boolean;
  toggle: () => void;
}

/** Bell state for one match's viewer page. */
export function useMatchNotify(matchId: string | null): MatchNotifyState {
  const [support, setSupport] = useState<PushSupport | 'pending'>('pending');
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [permissionDenied, setPermissionDenied] = useState(false);
  // The match the bell currently belongs to, readable from async
  // continuations that may resolve after the page has moved on.
  const matchIdRef = useRef<string | null>(matchId);

  useEffect(() => {
    matchIdRef.current = matchId;
    // Bug Hunt 4 (C-LOW-3): the bell's state belongs to ONE match.
    // When the page moves to another match, the previous match's
    // subscribed / busy / denied state must not leak into the new
    // one while its own topic lookup is still in flight — reset as
    // the new match's effect starts, so the first paint of the new
    // match is honest (not subscribed, idle, no stale denial).
    setSubscribed(false);
    setBusy(false);
    setPermissionDenied(false);
    let cancelled = false;
    void (async () => {
      const detected = currentPushSupport();
      if (cancelled) return;
      setSupport(detected);
      if (detected === 'supported' && matchId) {
        const topics = await getOwnTopics();
        if (!cancelled) setSubscribed(topics.includes(matchTopic(matchId)));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [matchId]);

  const toggle = (): void => {
    if (busy || !matchId || support !== 'supported') return;
    const forMatch = matchId;
    setBusy(true);
    void (async () => {
      try {
        if (subscribed) {
          await removeTopics([matchTopic(forMatch)]);
          // A toggle resolving after the page moved to another
          // match must not write the old match's outcome into the
          // new match's bell (C-LOW-3).
          if (matchIdRef.current === forMatch) setSubscribed(false);
        } else {
          const result = await addTopics([matchTopic(forMatch)]);
          if (matchIdRef.current !== forMatch) return;
          if (result === 'ok') setSubscribed(true);
          else if (result === 'denied') setPermissionDenied(true);
        }
      } finally {
        if (matchIdRef.current === forMatch) setBusy(false);
      }
    })();
  };

  return { support, subscribed, busy, permissionDenied, toggle };
}

export interface FollowedTeamsState {
  followedTeams: string[];
  toggleFollow: (team: string) => void;
}

/**
 * Local followed-teams state. The first render is always empty
 * (hydration-safe); the stored list loads in an effect.
 */
export function useFollowedTeams(): FollowedTeamsState {
  const [followedTeams, setFollowedTeams] = useState<string[]>([]);
  // Bug Hunt 4 (C-LOW-2): the ref is the synchronous source of
  // truth for toggles. Computing the next list from the rendered
  // state lost a toggle when two Follow buttons were tapped
  // inside one React batch: both handlers closed over the same
  // render's array and the second setState overwrote the first,
  // so the UI forgot a follow that storage had recorded. The ref
  // updates synchronously per toggle, so rapid toggles compose.
  const followedRef = useRef<string[]>([]);

  useEffect(() => {
    const stored = readFollowedTeams();
    followedRef.current = stored;
    setFollowedTeams(stored);
  }, []);

  const toggleFollow = (team: string): void => {
    const followed = !followedRef.current.includes(team);
    const next = followed
      ? [...followedRef.current, team]
      : followedRef.current.filter((name) => name !== team);
    followedRef.current = next;
    setFollowedTeams(next);
    void setTeamFollowed(team, followed);
  };

  return { followedTeams, toggleFollow };
}
