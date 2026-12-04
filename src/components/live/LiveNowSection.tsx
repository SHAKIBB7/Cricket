'use client';

/**
 * LiveNowSection — Home's "LIVE NOW" strip, as a deferring shell.
 *
 * Phase 5.2b (performance trims): the real section
 * (LiveNowSectionLive) statically imports the Firestore-backed live
 * services, which put the ~71 KB gz Firestore SDK chunk in Home's
 * initial bundle (Phase 5.2a baseline §5.2) even though Home's own
 * data is local and the strip is empty in most sessions. This
 * wrapper renders nothing — exactly the section's long-standing
 * empty state — and dynamic-imports the implementation once the
 * browser is idle (requestIdleCallback with a setTimeout fallback,
 * the SyncContext / New Match idle idiom), so the SDK leaves Home's
 * critical path and the strip appears a beat later when something
 * is live, as it already did behind the subscription's first
 * snapshot.
 *
 * Hydration-safe: the first render is null on server and client;
 * the load is scheduled from an effect, never during render.
 */

import React, { useEffect, useState, type ComponentType } from 'react';

export function LiveNowSection() {
  const [LiveImpl, setLiveImpl] = useState<ComponentType | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      import('./LiveNowSectionLive')
        .then((mod) => {
          if (!cancelled) setLiveImpl(() => mod.LiveNowSectionLive);
        })
        .catch(() => {
          // Chunk load failed (offline first visit): the strip
          // simply stays absent this session, like the
          // nothing-is-live state. Home itself is unaffected.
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
  }, []);

  if (!LiveImpl) return null;
  return <LiveImpl />;
}
