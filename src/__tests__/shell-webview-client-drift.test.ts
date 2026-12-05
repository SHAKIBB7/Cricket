import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { DYNAMIC_ROUTE_PATTERNS } from '../lib/shellRoutes';

/**
 * Interceptor drift guard (bug hunt 3, P3-5).
 *
 * ShellWebViewClient.java carries a hand-mirrored copy of
 * DYNAMIC_ROUTE_PATTERNS (prefixes, dynamic-segment indices,
 * placeholder asset paths). Before this test the only parity check
 * lived OUTSIDE the repo (~/workspace/rigs/shell-probe-intercept
 * .cjs), so a future route added to shellRoutes.ts but not to the
 * Java table — or a placeholder-path typo in Java — would silently
 * lose single-load serving for that route with nothing in CI
 * noticing. This test parses both tables and asserts they are
 * identical.
 *
 * It also pins the defensive properties added for P3-6/P3-7
 * (synthetic-response headers; flight-header gating of the .txt
 * mapping), which are otherwise code-proof only — no Android
 * build is possible in CI here.
 */

const javaSrc = fs.readFileSync(
  path.resolve(
    __dirname,
    '../../android/app/src/main/java/com/shakibb7/cricscorerpro/ShellWebViewClient.java',
  ),
  'utf-8',
);

/** Extracts the body of a `NAME = { ... };` initializer (anchored on the assignment so comment mentions of the name don't match). */
function initializerBody(name: string): string {
  const start = javaSrc.indexOf(`${name} =`);
  expect(start, `${name} present in ShellWebViewClient.java`).toBeGreaterThanOrEqual(0);
  const open = javaSrc.indexOf('{', start);
  const close = javaSrc.indexOf('};', open);
  return javaSrc.slice(open + 1, close);
}

function quotedStrings(chunk: string): string[] {
  return [...chunk.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
}

describe('ShellWebViewClient ↔ shellRoutes drift guard (P3-5)', () => {
  it('PATTERN_PREFIXES mirrors DYNAMIC_ROUTE_PATTERNS prefixSegments, in order', () => {
    const body = initializerBody('PATTERN_PREFIXES');
    const groups = [...body.matchAll(/\{([^{}]*)\}/g)].map((m) => quotedStrings(m[1]));
    expect(groups).toEqual(DYNAMIC_ROUTE_PATTERNS.map((p) => p.prefixSegments));
  });

  it('PATTERN_SEGMENT_INDICES mirrors the patterns segmentIndex values, in order', () => {
    const body = initializerBody('PATTERN_SEGMENT_INDICES');
    const indices = [...body.matchAll(/\d+/g)].map((m) => parseInt(m[0], 10));
    expect(indices).toEqual(DYNAMIC_ROUTE_PATTERNS.map((p) => p.segmentIndex));
  });

  it('PATTERN_PLACEHOLDER_ASSETS mirrors "public" + placeholderPath + "index.html"', () => {
    const assets = quotedStrings(initializerBody('PATTERN_PLACEHOLDER_ASSETS'));
    expect(assets).toEqual(
      DYNAMIC_ROUTE_PATTERNS.map((p) => `public${p.placeholderPath}index.html`),
    );
  });

  it('PATTERN_PLACEHOLDER_TXT_ASSETS mirrors "public" + placeholderPath + "index.txt"', () => {
    const assets = quotedStrings(initializerBody('PATTERN_PLACEHOLDER_TXT_ASSETS'));
    expect(assets).toEqual(
      DYNAMIC_ROUTE_PATTERNS.map((p) => `public${p.placeholderPath}index.txt`),
    );
  });

  it('every pattern is covered exactly once (no missing or extra Java rows)', () => {
    const body = initializerBody('PATTERN_PREFIXES');
    const rowCount = [...body.matchAll(/\{([^{}]*)\}/g)].length;
    expect(rowCount).toBe(DYNAMIC_ROUTE_PATTERNS.length);
    // Wave U1 (#12): 8 since the scorer-invite landing route
    // (/matches/join/[matchId]) joined the pattern table — the
    // Java mirror above gained the matching join rows.
    expect(DYNAMIC_ROUTE_PATTERNS.length).toBe(8);
  });
});

describe('ShellWebViewClient defensive properties (P3-6 / P3-7)', () => {
  it('P3-6: the synthetic response carries an explicit 200 status and no-store headers', () => {
    expect(javaSrc).toContain('setStatusCodeAndReasonPhrase(200, "OK")');
    expect(javaSrc).toContain('setResponseHeaders');
    expect(javaSrc).toContain('"Cache-Control", "no-store"');
  });

  it('P3-7: .txt stripping is gated on a positive flight-header check', () => {
    // The gate call must appear before the suffix-stripping block.
    const gateIdx = javaSrc.indexOf('if (!isFlightPayloadRequest(request))');
    const stripIdx = javaSrc.indexOf('rawPath.endsWith("/index.txt")');
    expect(gateIdx).toBeGreaterThanOrEqual(0);
    expect(stripIdx).toBeGreaterThan(gateIdx);
    // The check keys on the headers Next.js flight requests send.
    expect(javaSrc).toContain('"rsc"');
    expect(javaSrc).toContain('"next-router-state-tree"');
    expect(javaSrc).toContain('"next-router-prefetch"');
  });

  it('the catch-all fall-through to Capacitor default handling is untouched', () => {
    expect(javaSrc).toContain('return super.shouldInterceptRequest(view, request);');
  });
});
