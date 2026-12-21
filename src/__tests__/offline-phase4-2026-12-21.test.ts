/**
 * Offline Phase 4 pins (2026-12-21) — measurement/perf budgets.
 * - Every route has a bundle budget ceiling; when a build output
 *   exists, every route's modern initial JS is under its ceiling
 *   (same measurement as scripts/perf-measure.mjs --check).
 * - Web Vitals: poor-only thresholds + 10% sampling, dynamic
 *   import from ErrorReporterMount (initial bundle untouched).
 * - Cache diagnostics read-only + surfaced in Profile EN+BN.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isPoorVital, isSampledSession, VITAL_POOR_THRESHOLDS } from '@/infrastructure/monitoring/webVitals';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

const ALL_ROUTES = [
  '/', '/offline', '/matches', '/matches/new', '/matches/opening-players',
  '/matches/history', '/history', '/grounds', '/tournaments', '/tournaments/_',
  '/teams', '/players', '/players/_', '/profile', '/settings', '/help',
  '/analytics', '/live/tournaments', '/live/_', '/live/_/umpire',
  '/live/tournament/_', '/matches/center/_', '/matches/join/_',
  '/matches/score/_', '/matches/summary/_',
];

describe('Offline Phase 4 — bundle budgets all routes', () => {
  const budgets = JSON.parse(read('scripts/perf-budgets.json')) as {
    totalBuildBytes: number;
    routes: Record<string, number>;
  };

  it('every route has a sane ceiling and perf scripts exist', () => {
    for (const route of ALL_ROUTES) {
      expect(budgets.routes[route], route).toBeGreaterThan(100_000);
      expect(budgets.routes[route], route).toBeLessThan(2_500_000);
    }
    expect(budgets.totalBuildBytes).toBeGreaterThan(5_000_000);
    expect(read('scripts/perf-measure.mjs')).toContain('--check');
    const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    expect(pkg.scripts['perf:check']).toContain('perf-measure');
  });

  it('built routes are under budget when out/ exists', () => {
    if (!existsSync(join(process.cwd(), 'out/index.html'))) return;
    for (const route of ALL_ROUTES) {
      const htmlPath = route === '/'
        ? join(process.cwd(), 'out/index.html')
        : join(process.cwd(), 'out', `${route}.html`);
      if (!existsSync(htmlPath)) continue;
      const html = readFileSync(htmlPath, 'utf8');
      const modern = new Set(
        [...html.matchAll(/<script[^>]+src="(\/_next\/static\/[^"]+\.js)"[^>]*>/g)]
          .filter((m) => !m[0].includes('noModule'))
          .map((m) => decodeURIComponent(m[1])),
      );
      const total = [...modern].reduce(
        (sum, src) => sum + statSync(join(process.cwd(), 'out', src)).size,
        0,
      );
      expect(total, `${route} initial JS ${total}`).toBeLessThanOrEqual(budgets.routes[route]);
    }
  });
});

describe('Offline Phase 4 — web vitals sampling', () => {
  it('poor thresholds match web.dev and only poor reports', () => {
    expect(VITAL_POOR_THRESHOLDS).toEqual({ LCP: 2500, CLS: 0.1, INP: 200 });
    expect(isPoorVital('LCP', 2500)).toBe(false);
    expect(isPoorVital('LCP', 2501)).toBe(true);
    expect(isPoorVital('CLS', 0.11)).toBe(true);
    expect(isPoorVital('INP', 150)).toBe(false);
    expect(isPoorVital('LCP', Number.NaN)).toBe(false);
  });

  it('10% session sampling', () => {
    expect(isSampledSession(0.05)).toBe(true);
    expect(isSampledSession(0.5)).toBe(false);
  });

  it('vitals load dynamically and stay DSN-gated', () => {
    const mount = read('src/components/ErrorReporterMount.tsx');
    expect(mount).toContain("import('@/infrastructure/monitoring/webVitals')");
    expect(mount).not.toMatch(/^import .*webVitals/m);
    const vitals = read('src/infrastructure/monitoring/webVitals.ts');
    expect(vitals).toContain('NEXT_PUBLIC_SENTRY_DSN');
    expect(read('src/infrastructure/monitoring/sentryClient.ts')).toContain('captureClientVital');
  });
});

describe('Offline Phase 4 — cache diagnostics', () => {
  it('read-only diagnostics + Profile surfacing EN+BN', () => {
    const svc = read('src/infrastructure/storage/StorageManagerService.ts');
    expect(svc).toContain('getCacheDiagnostics');
    expect(svc).toContain('caches.keys()');
    const ui = read('src/components/profile/StorageDiagnosticsSection.tsx');
    expect(ui).toContain('getCacheDiagnostics');
    expect(ui).toContain('storage_cache_label');
    expect(read('src/i18n/en.ts')).toContain('storage_cache_label');
    expect(read('src/i18n/bn.ts')).toContain('storage_cache_label');
  });
});
