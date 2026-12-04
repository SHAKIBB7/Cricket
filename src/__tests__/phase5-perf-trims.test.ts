/**
 * Phase 5.2b — performance trims, regression pins.
 *
 * Baseline: PHASE5_PERF_BASELINE.md (Phase 5.2a, measured on the
 * v2.2.33 tree). Four structural trims, each pinned here in the
 * repo's source-pin style so a future refactor cannot silently
 * re-inflate the initial bundles:
 *
 *  1. Sentry: the SDK is dynamic-imported INSIDE the DSN env
 *     check (sentryClient/sentryServer) — no static @sentry/nextjs
 *     import may return to the monitoring modules or the mount.
 *  2. Home: LiveNowSection is an idle-deferring shell with no
 *     static live-service imports; the Firestore-backed
 *     implementation lives in LiveNowSectionLive.
 *  3. Warm pass: ServiceWorkerManager excludes the named
 *     on-demand chunk families (PDF/export + Lottie) from
 *     warmRouteAssets, matched on chunk id, never on hash.
 *  4. Route splitting: /profile lazy-loads UserProfileService
 *     (Firestore chain) from its handlers; the score page
 *     dynamic-imports the modal-only Scorers panel.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ServiceWorkerManager } from '../infrastructure/pwa/ServiceWorkerManager';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('Phase 5.2b — Sentry SDK deferred behind its DSN check', () => {
  it.each([
    'src/infrastructure/monitoring/sentryClient.ts',
    'src/infrastructure/monitoring/sentryServer.ts',
  ])('%s dynamic-imports the SDK and never binds it statically', (rel) => {
    const src = read(rel);
    expect(src).not.toMatch(/^import .* from '@sentry\/nextjs';/m);
    expect(src).toContain("await import('@sentry/nextjs')");
    // The env gate still precedes any SDK contact.
    expect(src.indexOf('NEXT_PUBLIC_SENTRY_DSN')).toBeLessThan(
      src.indexOf("await import('@sentry/nextjs')"),
    );
  });

  it('ErrorReporterMount keeps the init fire-and-forget', () => {
    const mount = read('src/components/ErrorReporterMount.tsx');
    expect(mount).toContain('void initSentryClient();');
  });
});

describe('Phase 5.2b — Home keeps Firestore out of its initial graph', () => {
  it('LiveNowSection is a shell: no static live-service imports, idle-scheduled dynamic load', () => {
    const shell = read('src/components/live/LiveNowSection.tsx');
    expect(shell).not.toMatch(/^import .* from '@\/infrastructure\/live\//m);
    expect(shell).not.toMatch(/^import .* from 'firebase\//m);
    expect(shell).toContain("import('./LiveNowSectionLive')");
    expect(shell).toContain('requestIdleCallback');
  });

  it('LiveNowSectionLive carries the Firestore-backed implementation', () => {
    const live = read('src/components/live/LiveNowSectionLive.tsx');
    expect(live).toContain('subscribeLiveMatches');
    expect(live).toContain('export function LiveNowSectionLive()');
  });

  it('the live viewer route still imports the watch service statically (load-bearing there)', () => {
    const viewer = read('src/app/live/[matchId]/client.tsx');
    expect(viewer).toMatch(/^import .* from '@\/infrastructure\/live\/LiveWatchService'/m);
  });
});

describe('Phase 5.2b — warm pass excludes the on-demand chunk families', () => {
  it('warmRouteAssets filters through the named exclusion list', () => {
    const manager = read('src/infrastructure/pwa/ServiceWorkerManager.ts');
    expect(manager).toContain('WARM_EXCLUDED_CHUNK_IDS');
    expect(manager).toContain('isWarmExcludedAsset');
    const warmFn = manager.slice(manager.indexOf('static async warmRouteAssets'));
    expect(warmFn).toContain('isWarmExcludedAsset');
    for (const id of ['9269', '164f4fb6', 'ad2866b8', '3818', '6994', '306', '3316', '6951', 'dc112a36']) {
      expect(manager).toContain(`'${id}'`);
    }
  });

  it('isWarmExcludedAsset matches chunk ids, not hashes', () => {
    // PDF/export family (filenames from the Phase 5.2a build scan).
    expect(ServiceWorkerManager.isWarmExcludedAsset('/_next/static/chunks/9269.b612e100880f082e.js')).toBe(true);
    expect(ServiceWorkerManager.isWarmExcludedAsset('/_next/static/chunks/164f4fb6.854c391d863b90ac.js')).toBe(true);
    expect(ServiceWorkerManager.isWarmExcludedAsset('/_next/static/chunks/ad2866b8.1fd5edbd6b1bba26.js')).toBe(true);
    // Lottie celebration family.
    expect(ServiceWorkerManager.isWarmExcludedAsset('/_next/static/chunks/306.166879e81ed554c7.js')).toBe(true);
    expect(ServiceWorkerManager.isWarmExcludedAsset('/_next/static/chunks/dc112a36.8473d663199f2f0f.js')).toBe(true);
    // Core assets stay warmed: framework, Dexie, route page chunks,
    // and small shared chunks that merely mention the libraries.
    expect(ServiceWorkerManager.isWarmExcludedAsset('/_next/static/chunks/fd9d1056-95de2ddfaf97f954.js')).toBe(false);
    expect(ServiceWorkerManager.isWarmExcludedAsset('/_next/static/chunks/5966-7cafd04025e42ef6.js')).toBe(false);
    expect(ServiceWorkerManager.isWarmExcludedAsset('/_next/static/chunks/2696-40d618edd4cb6858.js')).toBe(false);
    expect(ServiceWorkerManager.isWarmExcludedAsset('/_next/static/chunks/app/profile/page-1b39abfa92933cbc.js')).toBe(false);
    expect(ServiceWorkerManager.isWarmExcludedAsset('/manifest.json')).toBe(false);
  });
});

describe('Phase 5.2b — score + profile route splitting', () => {
  it('/profile lazy-loads UserProfileService from its handlers only', () => {
    const page = read('src/app/profile/page.tsx');
    expect(page).not.toMatch(/^import \{ UserProfileService \}/m);
    expect(page).toContain("await import('@/infrastructure/auth/UserProfileService')");
    const modal = read('src/components/profile/EditProfileModal.tsx');
    expect(modal).not.toMatch(/^import \{ UserProfileService \}/m);
    expect(modal).toContain("await import('@/infrastructure/auth/UserProfileService')");
  });

  it('the score page dynamic-imports the Scorers panel but keeps the claim banner static', () => {
    const score = read('src/app/matches/score/[matchId]/client.tsx');
    expect(score).toContain("import('@/components/scoring/MatchScorersPanelBody')");
    expect(score).not.toMatch(/^import \{\s*MatchScorersPanel,/m);
    expect(score).toContain('ScoringClaimBanner');
    // The panel module exists and owns the MatchSharingService chain.
    const body = read('src/components/scoring/MatchScorersPanelBody.tsx');
    expect(body).toContain('export function MatchScorersPanel(');
    expect(body).toContain('MatchSharingService');
    // …and the static banner module no longer carries that chain.
    const bannerModule = read('src/components/scoring/MatchScorersPanel.tsx');
    expect(bannerModule).not.toContain('MatchSharingService.addScorer');
    expect(bannerModule).toContain('export function ScoringClaimBanner(');
  });
});
