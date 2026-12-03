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
  // Bug Hunt 5 (C5-4): a generation counter, incremented on every
  // effect run (i.e. every matchId change). Async continuations —
  // the topic lookup AND an in-flight toggle — capture the
  // generation they started in and no-op once it has moved. The
  // Bug Hunt 4 guard compared the matchId VALUE, which has an ABA
  // hole: navigate A → B → A and a toggle started on the FIRST
  // visit to A passes the value check when it resolves during the
  // second visit, writing the old visit's outcome (and clearing
  // the new toggle's busy) into the current bell. Generations
  // never repeat, so a stale continuation can never match again.
  const generationRef = useRef(0);

  useEffect(() => {
    const generation = (generationRef.current += 1);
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
    const stale = (): boolean => cancelled || generationRef.current !== generation;
    void (async () => {
      const detected = currentPushSupport();
      if (stale()) return;
      setSupport(detected);
      if (detected === 'supported' && matchId) {
        const topics = await getOwnTopics();
        if (!stale()) setSubscribed(topics.includes(matchTopic(matchId)));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [matchId]);

  const toggle = (): void => {
    if (busy || !matchId || support !== 'supported') return;
    const forMatch = matchId;
    const generation = generationRef.current;
    setBusy(true);
    void (async () => {
      try {
        if (subscribed) {
          await removeTopics([matchTopic(forMatch)]);
          // A toggle resolving after the page moved on (including
          // away and BACK to the same match — C5-4) must not write
          // its outcome into the current visit's bell.
          if (generationRef.current === generation) setSubscribed(false);
        } else {
          const result = await addTopics([matchTopic(forMatch)]);
          if (generationRef.current !== generation) return;
          if (result === 'ok') setSubscribed(true);
          else if (result === 'denied') setPermissionDenied(true);
        }
      } finally {
        if (generationRef.current === generation) setBusy(false);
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

  // Bug Hunt 5 (C5-6): a monotonically increasing toggle sequence.
  // Only the LATEST toggle's service result may reconcile state —
  // an earlier toggle's late resolution must not clobber the list
  // a later toggle already computed.
  const toggleSeqRef = useRef(0);

  const toggleFollow = (team: string): void => {
    const followed = !followedRef.current.includes(team);
    const next = followed
      ? [...followedRef.current, team]
      : followedRef.current.filter((name) => name !== team);
    followedRef.current = next;
    setFollowedTeams(next);
    const seq = (toggleSeqRef.current += 1);
    void (async () => {
      try {
        // The service returns the EFFECTIVE followed list (its
        // persisted truth). When the persist failed, the returned
        // list is missing the just-toggled team — the hook adopts
        // it, so the UI can no longer show a follow that storage
        // never recorded (C5-6). A service that returns nothing
        // (older builds) leaves the optimistic local list in
        // place, preserving the C-LOW-2 composition semantics.
        const returned: unknown = await setTeamFollowed(team, followed);
        if (seq !== toggleSeqRef.current) return;
        if (Array.isArray(returned)) {
          const effective = returned.filter(
            (name): name is string => typeof name === 'string',
          );
          followedRef.current = effective;
          setFollowedTeams(effective);
        }
      } catch {
        // The service is documented never to throw; if it ever
        // did, the optimistic local list simply stands.
      }
    })();
  };

  return { followedTeams, toggleFollow };
}
