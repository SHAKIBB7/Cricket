import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Sunlight theme removal (2026-12-05) — migration pins.
 *
 * The app ships exactly two themes (light / dark). Users who had the
 * removed third theme stored in localStorage must land on LIGHT:
 * the anti-FOUC init script in layout.tsx adds no class for that
 * stored value (light is the classless :root default), the OS
 * colour-scheme preference must NOT override an explicit stored
 * choice, and no code path may resurrect the removed theme.
 *
 * Colour programme (2026-12-05) — dark flagship default: with NO
 * stored value the init script now applies dark regardless of the
 * OS preference. Explicit stored values still always win.
 */

const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.resolve(root, rel), 'utf-8');

function extractInitScript(): string {
  const layout = read('src/app/layout.tsx');
  const start = layout.indexOf("(function(){try{var t=localStorage.getItem('theme')");
  expect(start, 'theme init script present in layout.tsx').toBeGreaterThanOrEqual(0);
  const end = layout.indexOf('})();', start);
  expect(end).toBeGreaterThan(start);
  return layout.slice(start, end + '})();'.length);
}

function runInitScript(stored: string | null, prefersDark: boolean): Set<string> {
  const classes = new Set<string>();
  const localStorageStub = { getItem: (key: string) => (key === 'theme' ? stored : null) };
  const documentStub = {
    documentElement: {
      classList: {
        add: (c: string) => classes.add(c),
        remove: (c: string) => classes.delete(c),
        contains: (c: string) => classes.has(c),
      },
    },
  };
  const windowStub = { matchMedia: (_query: string) => ({ matches: prefersDark }) };
  const fn = new Function('localStorage', 'document', 'window', extractInitScript());
  fn(localStorageStub, documentStub, windowStub);
  return classes;
}

describe('stored theme preference migration (init script)', () => {
  it("a stored legacy third-theme value resolves to light (no class added)", () => {
    expect(runInitScript('sunlight', false)).toEqual(new Set());
  });

  it('a stored legacy value is an explicit choice: OS dark preference does not override it', () => {
    expect(runInitScript('sunlight', true)).toEqual(new Set());
  });

  it("stored 'dark' still applies the dark class", () => {
    expect(runInitScript('dark', false)).toEqual(new Set(['dark']));
  });

  it("stored 'light' applies no class", () => {
    expect(runInitScript('light', true)).toEqual(new Set());
  });

  it('no stored value defaults to dark when the OS prefers dark', () => {
    expect(runInitScript(null, true)).toEqual(new Set(['dark']));
  });

  it('no stored value defaults to dark even when the OS prefers light (dark flagship)', () => {
    expect(runInitScript(null, false)).toEqual(new Set(['dark']));
  });

  it('the full stored x OS matrix: stored always wins, unset is always dark, OS never matters', () => {
    const expected: Record<string, Set<string>> = {
      dark: new Set(['dark']),
      light: new Set(),
      sunlight: new Set(),
      bogus: new Set(),
      '': new Set(),
    };
    for (const [stored, classes] of Object.entries(expected)) {
      expect(runInitScript(stored, true), `stored=${stored} osDark`).toEqual(classes);
      expect(runInitScript(stored, false), `stored=${stored} osLight`).toEqual(classes);
    }
    expect(runInitScript(null, true)).toEqual(new Set(['dark']));
    expect(runInitScript(null, false)).toEqual(new Set(['dark']));
  });

  it('the init script never consults the OS colour-scheme preference', () => {
    expect(extractInitScript()).not.toContain('matchMedia');
  });

  it('the init script never adds the removed theme class for any stored value', () => {
    for (const stored of ['sunlight', 'dark', 'light', 'bogus', null]) {
      expect(runInitScript(stored, false).has('sunlight')).toBe(false);
      expect(runInitScript(stored, true).has('sunlight')).toBe(false);
    }
  });
});

describe('the removed theme leaves no trace in app source', () => {
  // src/lib/theme/scoreboard-themes.ts is the ONE deliberate exception:
  // its 'sunlight_contrast' entry is an independent scoreboard-overlay
  // colour scheme (one of six, picked on the score page) that was
  // never tied to the app theme, so it stays.
  const SCAN_DIRS = ['src/app', 'src/components', 'src/i18n', 'src/lib'];
  const EXCLUDED = new Set([path.normalize('src/lib/theme/scoreboard-themes.ts')]);

  function collect(dir: string, out: string[] = []): string[] {
    for (const entry of fs.readdirSync(path.resolve(root, dir), { withFileTypes: true })) {
      const rel = path.join(dir, entry.name);
      if (entry.isDirectory()) collect(rel, out);
      else if (/\.(ts|tsx|css)$/.test(entry.name)) out.push(rel);
    }
    return out;
  }

  it('no app/component/i18n/lib file mentions the removed theme', () => {
    const offenders = SCAN_DIRS.flatMap((d) => collect(d))
      .filter((f) => !EXCLUDED.has(path.normalize(f)))
      .filter((f) => /sunlight/i.test(read(f)));
    expect(offenders).toEqual([]);
  });

  it('the scoreboard overlay scheme list is untouched (independent concept)', () => {
    const themes = read('src/lib/theme/scoreboard-themes.ts');
    expect(themes).toContain("id: 'sunlight_contrast'");
  });
});
