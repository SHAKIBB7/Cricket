/**
 * Offline/Optimization Phase 1 pins (2026-12-21).
 * - Every route document is in the offline warm set + SW trim
 *   exemption, so airplane mode opens the full app.
 * - Dexie is lazy in the root-layout graph (StorageManagerService,
 *   localOwnerScope) — no static dexie-db import.
 * - Root motion surfaces use LazyMotion `m`; PDF overlay and the
 *   update ConfirmationDialog are dynamic.
 * - Bundle budget: when a build output exists, Home's modern
 *   initial JS stays under the Phase 1 ceiling (measured
 *   734,509 B after Phase 1 vs 924,085 B before).
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

const ALL_ROUTES = [
  '/', '/offline', '/matches', '/matches/new', '/matches/opening-players',
  '/matches/history', '/history', '/grounds', '/tournaments', '/tournaments/_',
  '/teams', '/players', '/players/_', '/profile', '/settings', '/help',
  '/analytics', '/live/tournaments', '/live/_', '/live/_/umpire',
  '/live/tournament/_', '/matches/center/_', '/matches/join/_',
  '/matches/score/_', '/matches/summary/_',
];

describe('Offline Phase 1 — all-route warm', () => {
  it('OfflineSetupService warms every route document', () => {
    const src = read('src/infrastructure/offline/OfflineSetupService.ts');
    for (const route of ALL_ROUTES) expect(src).toContain(`'${route}',`);
  });

  it('SW trim exemption covers every warmed route and limits fit the set', () => {
    const sw = read('public/sw.js');
    for (const route of ALL_ROUTES) expect(sw).toContain(`'${route}',`);
    expect(sw).toContain('const RUNTIME_CACHE_LIMIT = 400');
    expect(sw).toContain('stripRedirect'); // Safari guard preserved
  });
});

describe('Offline Phase 1 — bundle diet', () => {
  it('no static Dexie import in the root-layout graph', () => {
    const storage = read('src/infrastructure/storage/StorageManagerService.ts');
    expect(storage).not.toMatch(/^import \{ db/m);
    expect(storage).toContain("import('../database/dexie-db')");
    const scope = read('src/infrastructure/auth/localOwnerScope.ts');
    expect(scope).not.toMatch(/^import \{ db \}/m);
    expect(scope).toContain("await import('../database/dexie-db')");
  });

  it('root motion surfaces use LazyMotion m components', () => {
    expect(read('src/components/motion/MotionProvider.tsx')).toContain('LazyMotion');
    expect(read('src/app/layout.tsx')).toContain('<MotionProvider>');
    for (const f of [
      'src/components/layout/PageTransition.tsx',
      'src/components/navigation/CricketBottomNavigation.tsx',
      'src/components/common/SyncIndicator.tsx',
      'src/components/motion/Reveal.tsx',
      'src/components/motion/MediaReveal.tsx',
      'src/components/common/ToastNotification.tsx',
    ]) {
      const src = read(f);
      expect(src, f).not.toMatch(/\bmotion\./);
      expect(src, f).toContain('m.');
    }
  });

  it('PDF overlay and update dialog are dynamic', () => {
    expect(read('src/context/PdfGenerationContext.tsx')).toContain("dynamic(\n  () => import('@/components/common/PdfLoadingOverlay')");
    expect(read('src/context/SyncContext.tsx')).toContain("import('@/components/overlay/ConfirmationDialog')");
  });

  it('bundle budget: Home modern initial JS under Phase 1 ceiling when built', () => {
    const indexHtml = join(process.cwd(), 'out/index.html');
    if (!existsSync(indexHtml)) return; // source pins above still hold
    const html = readFileSync(indexHtml, 'utf8');
    const scripts = [...html.matchAll(/<script[^>]+src="(\/_next\/static\/[^"]+\.js)"[^>]*>/g)]
      .map((m) => m[0]);
    const modern = new Set(
      scripts
        .filter((tag) => !tag.includes('noModule'))
        .map((tag) => tag.match(/src="([^"]+)"/)?.[1])
        .filter(Boolean) as string[],
    );
    const total = [...modern].reduce(
      (sum, src) => sum + statSync(join(process.cwd(), 'out', src)).size,
      0,
    );
    // Before Phase 1: 924,085 B. Ceiling leaves headroom for
    // small features but catches a heavy SDK re-entering initial.
    expect(total).toBeLessThan(780_000);
  });
});
