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
    expect(page).toContain('rounded-2xl border border-[var(--hairline)] p-4 shadow-elev1 space-y-3');
    expect(page).toContain('grid grid-cols-1 lg:grid-cols-12 gap-4');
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
    expect(page).toContain('p-2 rounded-xl');
    expect(page).toContain('text-base sm:text-lg font-bold text-[var(--foreground)] num-font');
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
      expect(src).toContain('rounded-2xl border');
      expect(src).toMatch(/p-4|embedded/);
    }
  });
});

describe('Account & Profile compact round 2 (structural, 2026-12-14)', () => {
  it('hero: Scorer ID is a full-width row, not squeezed in identity column', () => {
    expect(page).toContain('{!isEditingName && <ScorerIdRow uid={user.uid} />}');
    const scorer = read('src/components/profile/ScorerIdRow.tsx');
    expect(scorer).toContain('whitespace-nowrap shrink-0');
    expect(scorer).toContain('truncate" title=');
  });

  it('quick navigation tiles are compact 3-col, pending fills orphan', () => {
    expect(page).toContain('grid grid-cols-3 lg:grid-cols-5');
    expect(page).toContain('col-span-2 lg:col-span-1');
  });

  it('cloud duplicate stat tiles collapsed to one strip; explainer collapsible', () => {
    expect(page).not.toContain('grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1');
    expect(page).toContain('Backed-up entity metrics: one compact strip');
    expect(page).toContain('<details className="group bg-muted/30');
  });

  it('install is one row; drive/file buttons side-by-side 44px; disaster box collapsible', () => {
    const install = read('src/components/profile/InstallAppCard.tsx');
    expect(install).toContain('rounded-2xl border border-[var(--hairline)] p-4');
    expect(install).not.toContain('flex-wrap');
    for (const f of ['src/components/profile/GoogleDriveBackupSection.tsx','src/components/profile/LocalFileBackupSection.tsx']) {
      const src = read(f);
      expect(src).toContain('grid grid-cols-2 gap-2');
      expect(src).toContain('min-h-[44px] justify-center');
    }
    expect(read('src/components/profile/GoogleDriveBackupSection.tsx')).toContain('<details className="group bg-muted/20');
  });

  it('preferences segmented controls are 40px total', () => {
    expect(page).toContain('p-0.5 rounded-lg');
    expect(page).toContain('min-h-[36px] rounded-md text-caption');
  });

  it('record wicket modal compact contract', () => {
    const modal = read('src/components/modals/OutModal.tsx');
    expect(modal).toContain('px-3 sm:px-4 py-2.5 space-y-2.5');
    expect(modal).toContain('min-h-[44px]');
    expect(modal).toContain('min-h-[48px]');
    expect(modal).not.toContain('space-y-3.5');
  });
});

describe('Quick Navigation tile order (TAIMUR 2026-12-14)', () => {
  it('tiles are two lines: icon + label same line, digit only below', () => {
    // Line 1 row: icon and label side by side (flex row, label flex-1)
    expect(page).toContain('flex items-center gap-1 text-[var(--muted-foreground)]');
    expect(page).toContain('font-medium leading-tight flex-1 min-w-0');
    // Old stacked label (own line under icon) is gone
    expect(page).not.toContain('font-medium leading-tight pt-1');
    for (const [key, expr] of [
      ['local_matches', 'stats.matchesCount'],
      ['saved_squads', 'stats.teamsCount'],
      ['tournaments_count', 'stats.tournamentsCount'],
      ['venues_count', 'stats.groundsCount'],
      ['pending_sync', 'stats.pendingSyncCount'],
    ] as const) {
      const labelIdx = page.indexOf(`{t('${key}'`);
      const countIdx = page.indexOf(`{${expr}}`, labelIdx);
      expect(labelIdx).toBeGreaterThan(-1);
      expect(countIdx).toBeGreaterThan(labelIdx);
    }
    expect(page).toContain('num-font leading-tight mt-auto pt-1');
    expect(page).toContain('min-h-[64px] active:scale-[0.98] cursor-pointer w-full h-full flex flex-col');
  });

  it('card titles wrap instead of truncating beside status pills', () => {
    expect(page).not.toContain("truncate\">\n                    {t('auto_cloud_backup'");
    expect(page).toContain('leading-tight break-words');
    for (const file of [
      'src/components/profile/GoogleDriveBackupSection.tsx',
      'src/components/profile/LocalFileBackupSection.tsx',
    ]) {
      expect(read(file)).toContain('font-bold text-base text-[var(--foreground)] leading-tight break-words');
    }
    const install = read('src/components/profile/InstallAppCard.tsx');
    expect(install).not.toContain('text-caption text-[var(--muted-foreground)] truncate');
    expect(install).toContain('leading-tight line-clamp-2');
  });
});
