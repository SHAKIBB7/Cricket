import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';

/**
 * Cloudflare Pages / Vercel routing parity (2026-12-22 audit).
 * Proven same-class mistakes this pins against:
 *  - /* splats swallowing list/static siblings (v2.3.85 bug)
 *  - static sibling under a dynamic parent missing its explicit
 *    rule in one slash variant: /live/tournaments (no slash)
 *    matched /live/:matchId and served the live-match shell on
 *    Pages, and the offline warm list caches that exact URL.
 *  - dynamic OG/twitter image routes 404ing on Pages.
 * Enumerates src/app routes so a NEW dynamic route or static
 * sibling fails here until _redirects + vercel.json cover it.
 */
const root = process.cwd();
const redirects = readFileSync(join(root, 'public/_redirects'), 'utf8');
const rules = redirects.split('\n').filter((l) => l.startsWith('/'))
  .map((l) => l.trim().split(/\s+/));
const vercel = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));

function pageRoutes(dir: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (!statSync(p).isDirectory()) {
      if (name === 'page.tsx') out.push(prefix || '/');
      continue;
    }
    if (name === 'api') continue;
    out.push(...pageRoutes(p, `${prefix}/${name}`));
  }
  return out;
}
const routes = pageRoutes(join(root, 'src/app'));
const dynamic = routes.filter((r) => r.includes('['));
const statik = routes.filter((r) => !r.includes('['));

describe('pages parity audit', () => {
  it('enumerates the full route set', () => {
    expect(routes.length).toBeGreaterThanOrEqual(25);
    expect(dynamic.length).toBeGreaterThanOrEqual(9);
  });

  it('no splat rules anywhere in _redirects', () => {
    for (const [src] of rules) expect(src).not.toContain('/*');
  });

  it('every dynamic route has a placeholder rewrite to its _ shell', () => {
    for (const r of dynamic) {
      const src = r.replace(/\[(\w+)\]/g, ':$1');
      const dest = `${r.replace(/\[\w+\]/g, '_')}/`;
      expect(rules.some(([s, d, c]) => s === src && d === dest && c === '200'),
        `${src} -> ${dest}`).toBe(true);
      // vercel.json carries the same rewrite
      expect(vercel.rewrites.some((w: any) => w.source === src),
        `vercel ${src}`).toBe(true);
    }
  });

  it('static siblings under a dynamic parent have explicit rules, both slash variants, before the generic rule', () => {
    // e.g. /live/tournaments sits under /live/[matchId]
    const parents = new Set(dynamic.map((r) => r.slice(0, r.indexOf('/['))));
    for (const s of statik) {
      const parent = [...parents].find((p) => s.startsWith(`${p}/`) && s.slice(p.length + 1).split('/').length === 1);
      if (!parent) continue;
      for (const variant of [s, `${s}/`]) {
        const idx = rules.findIndex(([src]) => src === variant);
        expect(idx, `${variant} explicit rule`).toBeGreaterThanOrEqual(0);
        const generic = rules.findIndex(([src]) => src.startsWith(`${parent}/:`) && src.split('/').length === variant.split('/').length);
        if (generic >= 0) expect(idx).toBeLessThan(generic);
      }
    }
  });

  it('dynamic OG/twitter image routes rewrite to the placeholder file', () => {
    for (const kind of ['opengraph-image', 'twitter-image']) {
      expect(rules.some(([s, d]) => s === `/live/:matchId/${kind}` && d === `/live/_/${kind}`)).toBe(true);
    }
    const headers = readFileSync(join(root, 'public/_headers'), 'utf8');
    expect(headers).toContain('/live/:matchId/opengraph-image');
  });

  it('offline warm list only contains real routes', () => {
    const warm = readFileSync(join(root, 'src/infrastructure/offline/OfflineSetupService.ts'), 'utf8');
    const urls = [...warm.matchAll(/'(\/[a-z0-9\-_\/]*)'/g)].map((m) => m[1])
      .filter((u) => !u.startsWith('/assets') && u !== '/manifest.json');
    const known = new Set([...statik, ...dynamic.map((r) => r.replace(/\[\w+\]/g, '_'))]);
    for (const u of urls) expect(known.has(u), `warm ${u}`).toBe(true);
  });
});
