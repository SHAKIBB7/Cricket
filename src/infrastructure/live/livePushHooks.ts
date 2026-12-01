/**
 * livePushHooks — React hooks over LivePushService (Live
 * improvement programme Phase 5, 2026-12-01).
 *
 * Split from LivePushService on purpose: the service is imported
 * by LivePublishService, whose module graph reaches server code
 * (the PDF export route), and React hooks must never enter that
 * graph. Only client components import this file.
 */

import { useEffect, useState } from 'react';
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

  useEffect(() => {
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
    setBusy(true);
    void (async () => {
      try {
        if (subscribed) {
          await removeTopics([matchTopic(matchId)]);
          setSubscribed(false);
        } else {
          const result = await addTopics([matchTopic(matchId)]);
          if (result === 'ok') setSubscribed(true);
          else if (result === 'denied') setPermissionDenied(true);
        }
      } finally {
        setBusy(false);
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

  useEffect(() => {
    setFollowedTeams(readFollowedTeams());
  }, []);

  const toggleFollow = (team: string): void => {
    const followed = !followedTeams.includes(team);
    setFollowedTeams(
      followed ? [...followedTeams, team] : followedTeams.filter((name) => name !== team),
    );
    void setTeamFollowed(team, followed);
  };

  return { followedTeams, toggleFollow };
}
