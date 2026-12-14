/**
 * TAIMUR 2026-12-14: Account & Profile boxes were oversized —
 * compact enterprise standard. Pins the compact layout contract:
 * 12px card padding on mobile, 12px section gaps, small uppercase
 * section headings, compact hero avatar, compact stat tiles,
 * 44px tap targets preserved on key actions.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '..', '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const page = read('src/app/profile/page.tsx');

describe('Account & Profile compact layout', () => {
  it('uses compact card padding and section gaps, no oversized boxes', () => {
    expect(page).not.toContain('p-4 sm:p-5');
    expect(page).not.toContain('space-y-4 sm:space-y-5');
    expect(page).not.toContain('gap-4 sm:gap-5');
    expect(page).toContain('p-3 sm:p-4 shadow-elev1 space-y-3');
    expect(page).toContain('grid grid-cols-1 lg:grid-cols-12 gap-3');
  });

  it('section headings are small uppercase, not text-lg', () => {
    expect(page).not.toContain('font-bold text-lg uppercase');
    expect(page).toContain('font-bold text-caption uppercase tracking-wider');
  });

  it('hero avatar is compact (48px signed-in, 44px guest)', () => {
    expect(page).toContain('w-12 h-12 rounded-full bg-[var(--muted)]');
    expect(page).toContain('w-11 h-11 rounded-full bg-[var(--muted)]');
    expect(page).not.toContain('w-16 h-16');
    expect(page).not.toContain('w-14 h-14');
  });

  it('stat tiles are compact with smaller numerals', () => {
    expect(page).toContain('p-2.5 rounded-lg');
    expect(page).toContain('text-lg sm:text-xl font-bold text-[var(--foreground)] num-font');
    expect(page).not.toContain('text-xl sm:text-2xl');
  });

  it('key actions keep 44px tap targets', () => {
    expect(page).toContain('min-h-[44px] rounded-lg');
    expect(page).toContain('px-3 py-2.5 min-h-[44px]');
  });

  it('profile sub-sections share the compact card contract', () => {
    for (const file of [
      'src/components/profile/GoogleDriveBackupSection.tsx',
      'src/components/profile/LocalFileBackupSection.tsx',
      'src/components/profile/InstallAppCard.tsx',
      'src/components/profile/SyncConflictsSection.tsx',
    ]) {
      const src = read(file);
      expect(src).not.toContain('p-4 sm:p-5');
      expect(src).toContain('rounded-xl border');
      expect(src).toContain('p-3 sm:p-4');
    }
  });
});
