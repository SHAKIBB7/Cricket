#!/usr/bin/env node
/**
 * Perf measure (Offline Phase 4, 2026-12-21).
 * Parses the static export in out/, computes per-route initial
 * JS/CSS (modern scripts only, nomodule polyfills excluded),
 * total build size and largest chunks. With --check, exits 1
 * when any route exceeds scripts/perf-budgets.json ceilings.
 * Usage: node scripts/perf-measure.mjs [--check] [--json]
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';

const root = process.cwd();
const out = join(root, 'out');
if (!existsSync(join(out, 'index.html'))) {
  console.error('out/ missing — run npm run build:shell first');
  process.exit(2);
}

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

const gzipCache = new Map();
function sizes(file) {
  if (!gzipCache.has(file)) {
    const buf = readFileSync(file);
    gzipCache.set(file, { bytes: buf.length, gzip: gzipSync(buf).length });
  }
  return gzipCache.get(file);
}

function routeInitial(htmlFile) {
  const html = readFileSync(htmlFile, 'utf8');
  const js = new Set();
  for (const m of html.matchAll(/<script[^>]+src="(\/_next\/static\/[^"]+\.js)"[^>]*>/g)) {
    if (!m[0].includes('noModule')) js.add(m[1]);
  }
  const css = new Set();
  for (const m of html.matchAll(/<link[^>]+href="(\/_next\/static\/[^"]+\.css)"[^>]*>/g)) css.add(m[1]);
  const sum = (set) => [...set].reduce(
    (acc, src) => {
      const s = sizes(join(out, decodeURIComponent(src)));
      return { bytes: acc.bytes + s.bytes, gzip: acc.gzip + s.gzip, files: acc.files + 1 };
    },
    { bytes: 0, gzip: 0, files: 0 },
  );
  return { js: sum(js), css: sum(css), htmlBytes: statSync(htmlFile).size };
}

const htmlFiles = walk(out).filter((f) => f.endsWith('.html') && !f.endsWith('404.html'));
const routes = {};
for (const f of htmlFiles) {
  let route = '/' + relative(out, f).replace(/\\/g, '/').replace(/\.html$/, '').replace(/\/index$/, '');
  if (route === '/index') route = '/';
  routes[route] = routeInitial(f);
}

const allFiles = walk(out);
const totalBytes = allFiles.reduce((s, f) => s + statSync(f).size, 0);
const jsChunks = allFiles.filter((f) => f.endsWith('.js'))
  .map((f) => ({ file: relative(out, f), ...sizes(f) }))
  .sort((a, b) => b.bytes - a.bytes);

const result = {
  totalBuildBytes: totalBytes,
  totalFiles: allFiles.length,
  jsChunkCount: jsChunks.length,
  largestChunks: jsChunks.slice(0, 10),
  routes,
};

const budgets = JSON.parse(readFileSync(join(root, 'scripts/perf-budgets.json'), 'utf8'));
const violations = [];
for (const [route, ceiling] of Object.entries(budgets.routes)) {
  const r = routes[route];
  if (!r) { violations.push(`${route}: route missing from build`); continue; }
  if (r.js.bytes > ceiling) violations.push(`${route}: initial JS ${r.js.bytes} > budget ${ceiling}`);
}
if (totalBytes > budgets.totalBuildBytes) {
  violations.push(`total build ${totalBytes} > budget ${budgets.totalBuildBytes}`);
}
result.violations = violations;

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(result, null, 2));
} else {
  const kb = (n) => `${(n / 1024).toFixed(0)} KB`;
  console.log(`Build: ${kb(totalBytes)} / ${allFiles.length} files, ${jsChunks.length} JS chunks`);
  console.log('\nRoute initial JS (modern) / gzip / CSS:');
  for (const [route, r] of Object.entries(routes).sort((a, b) => b[1].js.bytes - a[1].js.bytes)) {
    const budget = budgets.routes[route];
    console.log(`  ${route.padEnd(28)} ${kb(r.js.bytes).padStart(8)}  gz ${kb(r.js.gzip).padStart(8)}  css ${kb(r.css.bytes).padStart(7)}${budget ? `  budget ${kb(budget)}` : ''}`);
  }
  console.log('\nLargest chunks:');
  for (const c of result.largestChunks) console.log(`  ${c.file}  ${kb(c.bytes)} (gz ${kb(c.gzip)})`);
  if (violations.length) console.log(`\nBUDGET VIOLATIONS:\n  ${violations.join('\n  ')}`);
  else console.log('\nAll budgets OK.');
}
if (process.argv.includes('--check') && violations.length) process.exit(1);
