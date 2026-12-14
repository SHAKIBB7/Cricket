/**
 * TAIMUR's two B refinements (2026-12-14): navbar shadow+border+3D
 * separation from the white page, and the Lucide-compact cloud sync
 * icon geometry. Pins exact approved values so neither regresses.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('Navbar B — shadow + border + 3D (globals.css single source)', () => {
  const css = read('src/app/globals.css');
  const nav = read('src/components/navigation/CricketBottomNavigation.tsx');

  it('light canvas, emerald border, layered 3D shadow', () => {
    expect(css).toContain('rgba(255, 255, 255, 0.96) 0%');
    expect(css).toContain('rgba(248, 252, 249, 0.88) 55%');
    expect(css).toContain('rgba(238, 248, 241, 0.90) 100%');
    expect(css).toContain('border: 1px solid rgba(27, 122, 78, 0.22)');
    expect(css).toContain('0 20px 42px -10px rgba(15, 23, 42, 0.30)');
    expect(css).toContain('0 7px 18px -6px rgba(15, 23, 42, 0.18)');
    expect(css).toContain('inset 0 1.5px 1px rgba(255, 255, 255, 1)');
    expect(css).toContain('inset 0 -2px 3px rgba(15, 23, 42, 0.07)');
  });

  it('dark border and deep shadow', () => {
    expect(css).toContain('border: 1px solid rgba(52, 211, 153, 0.28)');
    expect(css).toContain('0 20px 44px -10px rgba(0, 0, 0, 0.65)');
    expect(css).toContain('0 7px 18px -6px rgba(0, 0, 0, 0.45)');
  });

  it('component carries no conflicting bg/border/shadow utilities', () => {
    expect(nav).toContain('liquid-glass-nav');
    expect(nav).not.toContain('border-white/60');
    expect(nav).not.toContain('bg-white/95');
    expect(nav).not.toContain('shadow-[0_14px_34px');
  });
});

describe('Sync icon B — Lucide compact geometry', () => {
  const src = read('src/components/common/SyncIndicator.tsx');

  it('18px display, exact cloud + arrow paths, 1.75 arrow stroke', () => {
    expect(src).toContain('w-[18px] h-[18px]');
    expect(src).toContain('M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z');
    expect(src).toContain('M14.8 12.9A2.9 2.9 0 0 0 9.2 12.9');
    expect(src).toContain('M14.8 10.8v2.1h-2.1');
    expect(src).toContain('M9.2 15.1A2.9 2.9 0 0 0 14.8 15.1');
    expect(src).toContain('M9.2 17.2v-2.1h2.1');
    expect(src).toContain('strokeWidth={1.75}');
  });

  it('7px status dot at -1.5px with card ring; spin origin kept', () => {
    expect(src).toContain('-top-[1.5px] -right-[1.5px] w-[7px] h-[7px]');
    expect(src).toContain('ring-[var(--card)]');
    expect(src).toContain("transformOrigin: '12px 14px'");
    expect(src).toContain('motion-reduce:animate-none');
  });
});
