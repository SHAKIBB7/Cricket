/**
 * Performance pass (2026-12-08): Vercel shell rewrites.
 *
 * A cold visit to a dynamic route (a shared live link, a score
 * deep link) used to pay the full 404-redirector bounce: the
 * static export has no file for a real id, so the request hit
 * 404.html, whose script stored the path and location.replace()d
 * to the placeholder shell — a second document load before the
 * app could start. vercel.json now rewrites each dynamic
 * pattern straight to its placeholder shell AT the real URL;
 * useShellRouteParam's pathname recovery (the same path the
 * Capacitor interceptor uses) picks the id out of the URL, so
 * the first document load is already the app.
 *
 * This pin keeps the rewrite table in lockstep with
 * DYNAMIC_ROUTE_PATTERNS in src/lib/shellRoutes.ts (plus the
 * umpire shell, which the pattern table reaches as a sub-path of
 * the live pattern), and pins the ordering Vercel needs:
 * specific patterns before the general /live/:matchId.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DYNAMIC_ROUTE_PATTERNS } from '@/lib/shellRoutes';

interface Rewrite {
  source: string;
  destination: string;
}

const vercel = JSON.parse(
  readFileSync(join(process.cwd(), 'vercel.json'), 'utf8'),
) as { rewrites: Rewrite[] };

describe('vercel.json shell rewrites', () => {
  it('rewrites every dynamic route pattern to its placeholder shell', () => {
    for (const pattern of DYNAMIC_ROUTE_PATTERNS) {
      const source = `/${[...pattern.prefixSegments, `:${pattern.paramName}`].join('/')}`;
      const hit = vercel.rewrites.find((r) => r.source === source);
      expect(hit, `missing rewrite for ${source}`).toBeTruthy();
      expect(hit?.destination).toBe(pattern.placeholderPath);
    }
  });

  it('rewrites the umpire sub-route to its own shell', () => {
    const hit = vercel.rewrites.find((r) => r.source === '/live/:matchId/umpire');
    expect(hit?.destination).toBe('/live/_/umpire/');
  });

  it('orders specific live patterns before the general one', () => {
    const idx = (source: string) => vercel.rewrites.findIndex((r) => r.source === source);
    expect(idx('/live/tournament/:key')).toBeGreaterThanOrEqual(0);
    expect(idx('/live/tournament/:key')).toBeLessThan(idx('/live/:matchId'));
    expect(idx('/live/:matchId/umpire')).toBeLessThan(idx('/live/:matchId'));
  });

  it('routes the static discovery page before the general live shell', () => {
    // Tournament Discovery (2026-12-14): /live/tournaments is a
    // static page beside /live/[matchId]; without this ordering
    // a cold deep link would be rewritten to the match shell
    // with matchId="tournaments".
    const idx = (source: string) => vercel.rewrites.findIndex((r) => r.source === source);
    const hit = vercel.rewrites.find((r) => r.source === '/live/tournaments');
    expect(hit?.destination).toBe('/live/tournaments/');
    expect(idx('/live/tournaments')).toBeLessThan(idx('/live/:matchId'));
  });
});
