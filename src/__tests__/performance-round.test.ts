/**
 * Performance round pins (2026-11-11).
 *
 * The owner's phone felt 'laggy' across the whole app even
 * though all data already lives on-device. Three structural
 * costs were addressed:
 * 1. Service-worker navigations were NETWORK-FIRST — every
 *    cold PWA launch paid a full document fetch on mobile
 *    data before anything rendered. Now stale-while-revalidate:
 *    the cached document renders instantly, a background fetch
 *    refreshes it. Shipped as CACHE_VERSION v2.2.8 so clients
 *    pick it up through the existing update flow. (Bumped to
 *    v2.3.100 with the 2026-11-12 version-skew fix: the navigation
 *    handler now serves the freshest revalidated document first
 *    and refreshes the precached shell copy — see sw.js.)
 * 2. Long-list cards render/paint only near the viewport
 *    (.cv-auto content-visibility) on History/Tournaments/Teams.
 * 3. Ambient Lottie loops pause while scrolled off-screen.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('performance round', () => {
  it('SW serves navigations stale-while-revalidate at v2.3.100', () => {
    const sw = read('public/sw.js');
    expect(sw).toContain("const CACHE_VERSION = 'v2.3.100'");
    const navFn = sw.slice(sw.indexOf('async function handleNavigationRequest'));
    // Cache is consulted and returned BEFORE awaiting the network.
    expect(navFn.indexOf('caches.match(request)')).toBeLessThan(
      navFn.indexOf('await networkPromise'),
    );
    expect(navFn).toContain('event.waitUntil(networkPromise)');
    // Version-skew fix: the freshest (runtime) document is
    // consulted before any other cache.
    expect(navFn.indexOf('runtimeCache.match(request)')).toBeLessThan(
      navFn.indexOf('caches.match(request)'),
    );
    const manager = read('src/infrastructure/pwa/ServiceWorkerManager.ts');
    expect(manager).toContain('cric-scorer-runtime-v2.3.100');
    expect(manager).toContain('cric-scorer-shell-v2.3.100');
  });

  it('precache carries only the shell; routes and fonts are runtime-cached (2026-11-20 diet)', () => {
    const sw = read('public/sw.js');
    const block = sw.slice(
      sw.indexOf('const PRECACHE_RESOURCES'),
      sw.indexOf('];', sw.indexOf('const PRECACHE_RESOURCES')),
    );
    const entries = [...block.matchAll(/'(\/[^']*)'/g)].map((m) => m[1]);
    // Route documents (beyond the / and /offline navigation
    // fallbacks) and the Bengali font TTFs left the precache:
    // they are cached at runtime (navigation SWR + offline warm
    // list; fonts cache-first via the static branch).
    for (const gone of [
      '/matches/new',
      '/matches/history',
      '/grounds',
      '/tournaments',
      '/teams',
      '/matches/opening-players',
      '/analytics',
      '/profile',
      '/fonts/NotoSansBengali-Regular.woff2',
      '/fonts/NotoSansBengali-Bold.woff2',
    ]) {
      expect(entries).not.toContain(gone);
    }
    // The true shell stays precached.
    for (const kept of ['/', '/offline', '/manifest.json', '/apple-touch-icon.png', '/assets/icon/cricket.png']) {
      expect(entries).toContain(kept);
    }
    // No duplicate entries (the old list precached 9
    // illustrations twice).
    expect(new Set(entries).size).toBe(entries.length);
    // Fonts are served cache-first through the static branch.
    expect(sw).toContain("url.includes('/fonts/')");
  });

  it('SW caches are bounded and quota-safe (bug hunt P-3)', () => {
    const sw = read('public/sw.js');
    // Entry limits + oldest-first eviction helper.
    expect(sw).toContain('RUNTIME_CACHE_LIMIT = 400'); // Offline Phase 1 all-route warm
    expect(sw).toContain('STATIC_CACHE_LIMIT = 400');
    expect(sw).toContain('async function trimCache');
    // Guarded put: a QuotaExceededError can never mask a good
    // network response as an offline failure.
    expect(sw).toContain('async function safeCachePut');
  });

  it('offline warm list covers /players', () => {
    expect(read('src/infrastructure/offline/OfflineSetupService.ts')).toContain("'/players',");
  });

  it('list cards opt into content-visibility', () => {
    expect(read('src/app/globals.css')).toContain('content-visibility: auto');
    expect(read('src/app/tournaments/page.tsx')).toContain('h-full cv-auto');
    expect(read('src/app/teams/page.tsx')).toContain('transition-all cv-auto');
    expect(read('src/app/matches/history/page.tsx')).toContain('shadow-elev1 cv-auto');
  });

  it('ambient Lottie loops pause off-screen', () => {
    for (const f of [
      'src/components/common/StadiumLottieAnimation.tsx',
      'src/components/common/PlaneLottieAnimation.tsx',
    ]) {
      const src = read(f);
      expect(src).toContain('new IntersectionObserver');
      expect(src).toContain('animItem.pause()');
    }
  });
});
