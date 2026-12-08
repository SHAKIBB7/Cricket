// @vitest-environment jsdom
/**
 * Bug Hunt 7 (2026-12-08) — BH7-L3: if the live subscription
 * never calls back (a stalled Firestore stream — the same silent
 * class as the 2026-12-07 outage), the broadcast page must not
 * sit on "Loading live match…" forever: after a grace period it
 * tells the viewer the connection is slow and offers a retry.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LiveMatchDocument } from '@/domain/live/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// The subscription NEVER invokes its callback.
vi.mock('@/infrastructure/live/LiveWatchService', () => ({
  LIVE_STALE_AFTER_MS: 6 * 60 * 60 * 1000,
  subscribeLiveMatch: (_id: string, _cb: (doc: LiveMatchDocument | null) => void) => () => undefined,
}));

vi.mock('@/infrastructure/live/LivePresenceService', () => ({
  useLiveViewerCount: () => null,
}));

vi.mock('@/lib/useShellRouteParam', () => ({
  useShellRouteParam: () => 'm-stuck-1',
}));

vi.mock('@/context/LanguageContext', () => ({
  useLanguage: () => ({
    t: (_key: string, fallback: string) => fallback,
    language: 'en' as const,
  }),
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: any) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import LiveMatchPage from '@/app/live/[matchId]/client';

describe('BH7-L3 — stalled live subscription surfaces a slow-connection state', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    container?.remove();
    container = null;
    vi.useRealTimers();
  });

  it('after the grace period the loading screen offers a retry instead of spinning forever', async () => {
    vi.useFakeTimers();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(<LiveMatchPage />);
    });
    expect(container.textContent).toContain('Loading live match');
    expect(container.textContent).not.toContain('taking longer than usual');
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    expect(container.textContent).toContain('taking longer than usual');
    expect(container.textContent).toContain('Retry');
  });
});
