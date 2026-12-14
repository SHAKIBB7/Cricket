/**
 * CSP ↔ Google Maps hosts pin (2026-12-14).
 *
 * Owner report: Auto-GPS got coordinates but never picked the
 * nearby stadium. Root cause: both CSP copies (header in
 * next.config.mjs, meta tag in src/app/layout.tsx) omitted
 * https://maps.googleapis.com from script-src, so the Maps JS
 * SDK was CSP-blocked, Places/Geocoder never loaded, and
 * ground detection silently fell back to a locality name.
 *
 * These pins keep the Maps script hosts allowed in BOTH copies
 * and keep the two script-src directives identical, so a
 * future CSP hardening cannot silently break Maps again.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

function scriptSrcOf(source: string): string {
  const match = source.match(/"script-src ([^"]+)"/);
  if (!match) throw new Error('script-src directive not found');
  return match[1];
}

describe('CSP allows the Google Maps JS SDK', () => {
  const headerCsp = read('next.config.mjs');
  const metaCsp = read('src/app/layout.tsx');

  it('header CSP script-src includes both Maps hosts', () => {
    const scriptSrc = scriptSrcOf(headerCsp);
    expect(scriptSrc).toContain('https://maps.googleapis.com');
    expect(scriptSrc).toContain('https://maps.gstatic.com');
  });

  it('meta CSP script-src includes both Maps hosts', () => {
    const scriptSrc = scriptSrcOf(metaCsp);
    expect(scriptSrc).toContain('https://maps.googleapis.com');
    expect(scriptSrc).toContain('https://maps.gstatic.com');
  });

  it('the two CSP copies keep identical script-src', () => {
    expect(scriptSrcOf(metaCsp)).toBe(scriptSrcOf(headerCsp));
  });

  it('connect-src still allows the Maps API origin in both copies', () => {
    for (const source of [headerCsp, metaCsp]) {
      const connect = source.match(/"connect-src ([^"]+)"/);
      expect(connect?.[1]).toContain('https://maps.googleapis.com');
    }
  });
});

describe('CSP allows the free OSM ground-name provider', () => {
  const headerCsp = read('next.config.mjs');
  const metaCsp = read('src/app/layout.tsx');
  const osmHosts = [
    'https://overpass-api.de',
    'https://overpass.kumi.systems',
    'https://nominatim.openstreetmap.org',
  ];

  it('connect-src includes Overpass + Nominatim hosts in both copies', () => {
    for (const source of [headerCsp, metaCsp]) {
      const connect = source.match(/"connect-src ([^"]+)"/);
      for (const host of osmHosts) {
        expect(connect?.[1]).toContain(host);
      }
    }
  });

  it('the two CSP copies keep identical connect-src', () => {
    const connectOf = (source: string) => source.match(/"connect-src ([^"]+)"/)?.[1];
    expect(connectOf(metaCsp)).toBe(connectOf(headerCsp));
  });
});
