// @vitest-environment jsdom
/**
 * Phase 5.2b (performance trims) — LiveNowSection deferral.
 *
 * The wrapper must keep the Firestore SDK out of Home's initial
 * bundle: it renders nothing (the section's long-standing empty
 * state) and only loads LiveNowSectionLive once the browser is
 * idle — requestIdleCallback when available, a setTimeout fallback
 * otherwise — and never after unmount.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/components/live/LiveNowSectionLive', () => ({
  LiveNowSectionLive: () => React.createElement('div', null, 'live-impl-stub'),
}));

import { LiveNowSection } from '@/components/live/LiveNowSection';

describe('LiveNowSection — idle-deferred shell (Phase 5.2b)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    delete (window as any).requestIdleCallback;
    delete (window as any).cancelIdleCallback;
    vi.useRealTimers();
  });

  it('renders nothing until the idle callback fires, then mounts the live implementation', async () => {
    let idleCb: (() => void) | null = null;
    (window as any).requestIdleCallback = (cb: () => void) => {
      idleCb = cb;
      return 7;
    };
    (window as any).cancelIdleCallback = () => undefined;

    act(() => {
      root.render(<LiveNowSection />);
    });
    expect(container.textContent).not.toContain('live-impl-stub');
    expect(idleCb).toBeTypeOf('function');

    await act(async () => {
      idleCb!();
    });
    expect(container.textContent).toContain('live-impl-stub');
  });

  it('falls back to a timer when requestIdleCallback is unavailable', async () => {
    delete (window as any).requestIdleCallback;
    vi.useFakeTimers();

    act(() => {
      root.render(<LiveNowSection />);
    });
    expect(container.textContent).not.toContain('live-impl-stub');

    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(container.textContent).toContain('live-impl-stub');
  });

  it('does not mount the implementation after unmount', async () => {
    let idleCb: (() => void) | null = null;
    (window as any).requestIdleCallback = (cb: () => void) => {
      idleCb = cb;
      return 9;
    };
    (window as any).cancelIdleCallback = () => undefined;

    act(() => {
      root.render(<LiveNowSection />);
    });
    act(() => root.unmount());
    await act(async () => {
      idleCb!();
    });
    expect(container.textContent).not.toContain('live-impl-stub');
  });
});
