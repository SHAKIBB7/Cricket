// @vitest-environment jsdom
/**
 * useShellRouteParam recovery precedence (bug hunt 3, P3-1).
 *
 * The hook recovers a dynamic route's real id after mount when the
 * mounted shell's param is frozen to the `_` placeholder. Two
 * sources exist:
 *  - window.location.pathname — authoritative when the
 *    ShellWebViewClient interceptor served the shell AT the real
 *    URL (the real id is in the address bar);
 *  - sessionStorage 'csp:redirect-path' — written by the 404
 *    redirector just before it location.replace()d to the
 *    placeholder path.
 *
 * P3-1: the stored path used to be tried FIRST, gated only by a
 * prefix check — so a stale stored path for match A (stored by an
 * earlier redirector flow whose placeholder page never mounted to
 * consume it) made match B's interceptor-served page resolve A.
 * The wrong match opened and could be scored into. The pin below
 * (stored=A + pathname=B → B) fails on the old precedence and
 * passes on the fixed one; the redirector flow (placeholder
 * pathname + stored path) must keep resolving the stored id.
 */
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderToHtml } from './helpers/render-dom';

let mockParams: Record<string, string> = { matchId: '_' };
let mockPathname = '/';

vi.mock('next/navigation', () => ({
  useParams: () => mockParams,
  usePathname: () => mockPathname,
}));

import { useShellRouteParam, REDIRECT_PATH_STORAGE_KEY } from '../lib/useShellRouteParam';

function Probe() {
  const id = useShellRouteParam('matchId', 2);
  return <div>{id ?? 'NONE'}</div>;
}

function renderAt(pathname: string, stored?: string) {
  window.history.pushState({}, '', pathname);
  mockPathname = pathname;
  if (stored !== undefined) {
    window.sessionStorage.setItem(REDIRECT_PATH_STORAGE_KEY, stored);
  }
  return renderToHtml(<Probe />);
}

describe('useShellRouteParam (P3-1 precedence)', () => {
  beforeEach(() => {
    mockParams = { matchId: '_' };
    window.sessionStorage.clear();
    window.history.pushState({}, '', '/');
  });

  it('PIN: stored path for match A never outranks a real pathname for match B', () => {
    const html = renderAt('/matches/score/match-B/', '/matches/score/match-A/');
    expect(html).toContain('match-B');
    expect(html).not.toContain('match-A');
  });

  it('consumes the stale stored key when the pathname wins', () => {
    renderAt('/matches/score/match-B/', '/matches/score/match-A/');
    expect(window.sessionStorage.getItem(REDIRECT_PATH_STORAGE_KEY)).toBeNull();
  });

  it('still recovers the stored id on the placeholder pathname (redirector flow)', () => {
    const html = renderAt('/matches/score/_/', '/matches/score/match-A/');
    expect(html).toContain('match-A');
    expect(window.sessionStorage.getItem(REDIRECT_PATH_STORAGE_KEY)).toBeNull();
  });

  it('recovers from the pathname alone when nothing is stored (interceptor flow)', () => {
    const html = renderAt('/matches/score/match-B/');
    expect(html).toContain('match-B');
  });

  it('ignores a stored path from a different route pattern', () => {
    const html = renderAt('/matches/score/match-B/', '/players/player-1/');
    expect(html).toContain('match-B');
  });

  it('resolves the stored id when it matches the current real pathname', () => {
    const html = renderAt('/matches/score/match-A/', '/matches/score/match-A/');
    expect(html).toContain('match-A');
  });

  it('returns the direct param untouched when it is not a placeholder (web build)', () => {
    mockParams = { matchId: 'real-1' };
    const html = renderAt('/matches/score/real-1/', '/matches/score/match-A/');
    expect(html).toContain('real-1');
  });
});
