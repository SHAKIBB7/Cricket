import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { resolveThemePreference } from '@/lib/theme/resolve-theme';

/**
 * Colour programme (2026-12-05) — CREX-style identity pins.
 *
 * 1. ONE brand emerald scale in globals.css; every green semantic
 *    token in both themes is a step of it (no stray greens).
 * 2. Signature gold exists only on the LIVE-badge moment surfaces.
 * 3. Dark-flagship theme resolution: the shared resolver and its
 *    two call sites (Navigation, Profile) agree; a stored value
 *    always wins, unset always resolves dark.
 */

const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.resolve(root, rel), 'utf-8');
const css = read('src/app/globals.css');

function themeTokens(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  expect(start, `theme block ${selector} exists`).toBeGreaterThanOrEqual(0);
  const block = css.slice(start, css.indexOf('}', start));
  const tokens: Record<string, string> = {};
  for (const m of block.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    tokens[m[1]] = m[2].toLowerCase();
  }
  return tokens;
}

function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const f = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

const light = themeTokens(':root');
const dark = themeTokens('.dark');

const BRAND_SCALE: Record<string, string> = {
  'brand-50': '#ecfdf5',
  'brand-100': '#d1fae5',
  'brand-200': '#a7f3d0',
  'brand-300': '#6ee7b7',
  'brand-400': '#34d399',
  'brand-500': '#10b981',
  'brand-600': '#059669',
  'brand-700': '#1b7a4e',
  'brand-800': '#047857',
  'brand-900': '#065f46',
  'brand-925': '#0b3d2e',
  'brand-950': '#022c22',
};

describe('one brand emerald scale', () => {
  it('defines the full documented scale in :root', () => {
    for (const [step, hex] of Object.entries(BRAND_SCALE)) {
      expect(light[step], `--${step}`).toBe(hex);
    }
  });

  it('the scale is strictly ordered by luminance (50 lightest -> 950 darkest)', () => {
    const steps = Object.keys(BRAND_SCALE);
    for (let i = 1; i < steps.length; i++) {
      expect(
        luminance(BRAND_SCALE[steps[i]]),
        `${steps[i]} darker than ${steps[i - 1]}`,
      ).toBeLessThan(luminance(BRAND_SCALE[steps[i - 1]]));
    }
  });

  it('light primary and success are the brand-700 step (unchanged brand colour)', () => {
    expect(light['primary']).toBe(BRAND_SCALE['brand-700']);
    expect(light['success']).toBe(BRAND_SCALE['brand-700']);
  });

  it('light accent is a step of the same scale (brand-800), not the retired material green', () => {
    expect(light['accent']).toBe(BRAND_SCALE['brand-800']);
    expect(light['accent']).not.toBe('#2e7d32');
  });

  it('dark primary, accent and success are the brand-500 step', () => {
    expect(dark['primary']).toBe(BRAND_SCALE['brand-500']);
    expect(dark['accent']).toBe(BRAND_SCALE['brand-500']);
    expect(dark['success']).toBe(BRAND_SCALE['brand-500']);
  });

  it('no green semantic token in either theme sits outside the scale', () => {
    const scaleValues = new Set(Object.values(BRAND_SCALE));
    for (const [name, tokens] of [['light', light], ['dark', dark]] as const) {
      for (const token of ['primary', 'accent', 'success']) {
        expect(scaleValues.has(tokens[token]), `${name} --${token} is a brand step`).toBe(true);
      }
    }
  });
});

describe('signature gold — moments only', () => {
  it('gold tokens are identical in both themes (a signature does not change)', () => {
    expect(light['gold']).toBe('#eab308');
    expect(dark['gold']).toBe(light['gold']);
    expect(dark['gold-foreground']).toBe(light['gold-foreground']);
  });

  it('gold classes/vars appear ONLY in the LIVE badge files', () => {
    const GOLD_USE = /(?:bg|text|border|ring|fill|stroke|from|via|to)-gold\b|var\(--gold/;
    const allowed = new Set([
      path.normalize('src/app/live/[matchId]/client.tsx'),
      path.normalize('src/components/live/LiveNowSectionLive.tsx'),
      // Tournament Centre Phase 2 (2026-12-13): the followed-
      // tournament Home card carries the same gold LIVE badge.
      path.normalize('src/components/live/FollowedTournamentsSectionLive.tsx'),
      // Tournament Discovery (2026-12-14): the discovery card
      // carries the same gold LIVE badge. Extracted to the
      // shared list component the same day (Public tab inside
      // Tournaments & Leagues + standalone /live/tournaments).
      path.normalize('src/components/live/PublicTournamentsList.tsx'),
    ]);
    const offenders: string[] = [];
    const collect = (dir: string) => {
      for (const entry of fs.readdirSync(path.resolve(root, dir), { withFileTypes: true })) {
        const rel = path.join(dir, entry.name);
        if (entry.isDirectory()) collect(rel);
        else if (/\.(ts|tsx)$/.test(entry.name) && GOLD_USE.test(read(rel))) offenders.push(path.normalize(rel));
      }
    };
    collect('src/app');
    collect('src/components');
    expect(offenders.sort()).toEqual([...allowed].sort());
  });
});

describe('dark-flagship theme resolution', () => {
  it('resolver matrix: stored wins, unset is dark, legacy/garbage stored values land on light', () => {
    expect(resolveThemePreference('dark')).toBe('dark');
    expect(resolveThemePreference('light')).toBe('light');
    expect(resolveThemePreference(null)).toBe('dark');
    expect(resolveThemePreference(undefined)).toBe('dark');
    // A stored value naming a theme the app no longer ships was an
    // explicit choice — it resolves to light, never to the default.
    expect(resolveThemePreference('sunlight')).toBe('light');
    expect(resolveThemePreference('bogus')).toBe('light');
    expect(resolveThemePreference('')).toBe('light');
  });

  it('Navigation and Profile resolve through the shared resolver (no local OS-based logic)', () => {
    for (const rel of ['src/components/layout/Navigation.tsx', 'src/app/profile/page.tsx']) {
      const src = read(rel);
      expect(src, `${rel} uses resolveThemePreference`).toContain('resolveThemePreference');
      expect(src, `${rel} has no OS colour-scheme theme logic`).not.toContain('prefers-color-scheme');
    }
  });
});
