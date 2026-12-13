'use client';

/**
 * FollowedTournamentsSection — Home's "Followed Tournaments"
 * cards (Tournament Centre Phase 2, 2026-12-13), as a
 * deferring shell in the LiveNowSection idiom.
 *
 * The shell itself only reads the device-local follow list
 * (no Firestore import): users who follow nothing — the common
 * case — never download the implementation chunk, and Home's
 * layout is byte-identical to before Phase 2. Only when at
 * least one tournament is followed does it idle-load the
 * Firestore-backed cards.
 *
 * Hydration-safe: first render is null on server and client;
 * the follow list loads in an effect.
 */

import React, { useEffect, useState, type ComponentType } from 'react';
import { readFollowedTournaments } from '@/infrastructure/live/followedTournaments';

export function FollowedTournamentsSection() {
  const [LiveImpl, setLiveImpl] = useState<ComponentType | null>(null);
  const [hasFollowed, setHasFollowed] = useState(false);

  useEffect(() => {
    const check = () => setHasFollowed(readFollowedTournaments().length > 0);
    check();
    window.addEventListener('csp:followed-tournaments-changed', check);
    return () => window.removeEventListener('csp:followed-tournaments-changed', check);
  }, []);

  useEffect(() => {
    if (!hasFollowed || LiveImpl) return;
    let cancelled = false;
    const load = () => {
      import('./FollowedTournamentsSectionLive')
        .then((mod) => {
          if (!cancelled) setLiveImpl(() => mod.FollowedTournamentsSectionLive);
        })
        .catch(() => {
          // Chunk load failed (offline first visit): the cards
          // simply stay absent this session; Home is unaffected.
        });
    };

    let idleId: number | undefined;
    let timerId: ReturnType<typeof setTimeout> | undefined;
    const ric = (
      window as typeof window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
      }
    ).requestIdleCallback;
    if (typeof ric === 'function') {
      idleId = ric(load, { timeout: 2000 });
    } else {
      timerId = setTimeout(load, 200);
    }

    return () => {
      cancelled = true;
      if (idleId !== undefined) {
        const cic = (
          window as typeof window & {
            cancelIdleCallback?: (id: number) => void;
          }
        ).cancelIdleCallback;
        if (typeof cic === 'function') cic(idleId);
      }
      if (timerId !== undefined) clearTimeout(timerId);
    };
  }, [hasFollowed, LiveImpl]);

  if (!hasFollowed || !LiveImpl) return null;
  return <LiveImpl />;
}
