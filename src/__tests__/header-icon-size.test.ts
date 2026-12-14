/**
 * TAIMUR (2026-12-14): the header brand icon was 24px beside 40px
 * right-side boxes (cloud/moon/profile) — he chose 40px, same as
 * the boxes (sm:44 to match their sm size). Desktop sidebar icon
 * aligned 36px -> 40px. Artwork unchanged (his cricket.png).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '..', '..');
const nav = readFileSync(join(root, 'src/components/layout/Navigation.tsx'), 'utf8');

describe('Header brand icon size (40px, matches right-side boxes)', () => {
  it('mobile header icon is 40px (sm:44), rounded-xl like the boxes', () => {
    expect(nav).toContain('rounded-xl p-1 w-10 h-10 sm:w-11 sm:h-11');
    expect(nav).not.toContain('rounded-md p-0.5 w-6 h-6');
  });

  it('desktop sidebar icon aligned to 40px', () => {
    expect(nav).toContain('rounded-xl w-10 h-10 p-1 shrink-0');
    expect(nav).not.toContain('rounded-xl w-9 h-9 p-1 shrink-0');
  });

  it('both surfaces keep his artwork, object-contain, 40px intrinsic', () => {
    expect(nav.match(/\/assets\/icon\/cricket\.png/g)).toHaveLength(2);
    expect(nav.match(/object-contain w-full h-full" width=\{40\} height=\{40\}/g)).toHaveLength(2);
  });

  it('title shimmer untouched beside the icon', () => {
    expect(nav).toContain('brand-title-shimmer text-body-small whitespace-nowrap');
    expect(nav).toContain('brand-title-shimmer text-card-title truncate');
  });
});
