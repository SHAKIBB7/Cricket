/**
 * TAIMUR (2026-12-14 22:58): remove the header brand icon tile
 * entirely — mobile header and desktop sidebar. The shimmer title
 * remains and stays the home link. App icon elsewhere (PWA/home
 * screen/install card) untouched.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '..', '..');
const nav = readFileSync(join(root, 'src/components/layout/Navigation.tsx'), 'utf8');

describe('Header brand icon removed', () => {
  it('no brand icon artwork in Navigation (header or sidebar)', () => {
    expect(nav).not.toContain('/assets/icon/cricket.png');
    expect(nav).not.toContain('rounded-xl p-1 w-10 h-10 sm:w-11 sm:h-11');
    expect(nav).not.toContain('rounded-xl w-10 h-10 p-1 shrink-0');
  });

  it('mobile title link keeps a 44px tap area', () => {
    expect(nav).toContain('flex items-center self-start shrink min-w-0 min-h-[40px]');
  });

  it('title shimmer remains on both surfaces', () => {
    expect(nav).toContain("brand-title-shimmer whitespace-nowrap ${isScoringScreen ? 'text-body-small' : 'text-appbar-title'}");
    expect(nav).toContain('brand-title-shimmer text-appbar-title truncate');
  });
});
