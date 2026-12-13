/**
 * Bengali letter-spacing guard (TAIMUR, 2026-12-13): he reported many
 * conjunct spellings (যুক্তাক্ষর) rendering broken in the main program.
 * Root cause: tracking (letter-spacing) is used on micro-labels,
 * buttons and headings across the app, and every browser engine
 * inserts the tracking space INSIDE half-form Bengali conjuncts,
 * splitting joined spellings apart (W3C Bengali gap analysis,
 * issue #117). The Bengali strings and the self-hosted font were
 * audited clean — the defect was purely the tracking.
 *
 * The fix zeroes letter-spacing in Bengali mode only
 * (html[lang="bn"], set by LanguageContext) for every surface that
 * sets it: tracking utilities incl. arbitrary values, and the .btn
 * family which bakes tracking-tight in via @apply. The Wagon Wheel
 * picker's SVG side markers carry letterSpacing as a prop, so they
 * zero it when the translated marker is Bengali. English mode keeps
 * its tracking everywhere.
 */
import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf-8');

describe('Bengali mode carries no letter-spacing (যুক্তাক্ষর guard)', () => {
  const globals = read('app/globals.css');

  it('zeroes tracking utilities under html[lang="bn"]', () => {
    expect(globals).toContain('html[lang="bn"] [class*="tracking-"]');
  });

  it('zeroes the .btn family (tracking-tight baked in via @apply)', () => {
    for (const cls of ['.btn-primary', '.btn-secondary', '.btn-ghost', '.btn-danger']) {
      expect(globals).toContain(`html[lang="bn"] ${cls}`);
    }
    const guard = globals.slice(globals.indexOf('html[lang="bn"] [class*="tracking-"]'));
    expect(guard.slice(0, 400)).toContain('letter-spacing: normal');
  });

  it('does not touch English mode', () => {
    // The guard is scoped to lang="bn" only — no unscoped reset.
    expect(globals).not.toMatch(/^\s*\[class\*="tracking-"\]\s*\{/m);
  });

  it('wagon picker side markers track only in English', () => {
    const picker = read('components/scoring/ShotZonePicker.tsx');
    expect(picker).not.toContain('letterSpacing={1}');
    expect(picker).toContain('letterSpacing={markerTracking}');
  });
});
