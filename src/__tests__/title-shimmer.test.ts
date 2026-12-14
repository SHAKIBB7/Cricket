/**
 * TAIMUR (2026-12-14): the flat one-colour "Cricket Scorer Pro"
 * header title gets a slow electric-blue light sweeping through
 * the letters. Pins the shimmer class, keyframes, dark variant,
 * reduced-motion stop, and both title surfaces (mobile header +
 * desktop sidebar).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('Brand title shimmer (globals.css single source)', () => {
  const css = read('src/app/globals.css');
  const nav = read('src/components/layout/Navigation.tsx');

  it('light: deep emerald ink base, electric-blue band, clipped to text', () => {
    expect(css).toContain('.brand-title-shimmer {');
    expect(css).toContain('#0d3b26 40%');
    expect(css).toContain('#2563eb 47%');
    expect(css).toContain('#38bdf8 50%');
    expect(css).toContain('#2563eb 53%');
    expect(css).toContain('background-size: 200% 100%');
    expect(css).toContain('-webkit-background-clip: text');
    expect(css).toContain('background-clip: text');
    expect(css).toContain('-webkit-text-fill-color: transparent');
  });

  it('dark: brighter emerald base, cyan/electric band', () => {
    expect(css).toContain('.dark .brand-title-shimmer {');
    expect(css).toContain('#6ee7b7 40%');
    expect(css).toContain('#38bdf8 47%');
    expect(css).toContain('#bae6fd 50%');
  });

  it('slow continuous sweep, CSS only', () => {
    expect(css).toContain('animation: brand-title-sweep 7s linear infinite');
    expect(css).toContain('@keyframes brand-title-sweep');
    expect(css).toContain('0% { background-position: 100% 0; }');
    expect(css).toContain('100% { background-position: 0% 0; }');
  });

  it('reduced motion: static gradient, no animation', () => {
    const block = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)', css.indexOf('.brand-title-shimmer')));
    expect(block).toContain('.brand-title-shimmer');
    expect(block).toContain('animation: none');
  });

  it('both title surfaces use the shimmer class, old flat gradient gone', () => {
    expect(nav.match(/brand-title-shimmer/g)).toHaveLength(2);
    expect(nav).not.toContain('from-emerald-600 to-green-500');
    // TAIMUR 2026-12-14: title anchored top-left corner at the
    // 16px size token (TAIMUR: 20px too big); scoring header keeps
    // the compact size so SCOREBOARD + actions still fit 393px.
    expect(nav).toContain('items-start justify-between');
    expect(nav).toContain('flex items-center self-start shrink min-w-0 min-h-[40px]');
    expect(nav).toContain("isScoringScreen ? 'text-body-small' : 'text-appbar-title'");
    expect(nav).toContain('brand-title-shimmer text-appbar-title truncate');
    const tw = read('tailwind.config.js');
    expect(tw).toContain("'appbar-title': ['1rem'");
  });
});
