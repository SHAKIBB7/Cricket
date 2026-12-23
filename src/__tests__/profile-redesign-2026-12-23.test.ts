/**
 * TAIMUR 2026-12-23 Profile redesign rules:
 * 1 spacing not lines (group gaps: 24px at redesign, TAIMUR chose 16px same day), 2 hairline 1px light
 * borders, 3 inset dividers from the text column.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
const root = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const page = read('src/app/profile/page.tsx');

describe('Profile redesign 2026-12-23', () => {
  it('16px group rhythm, header has no line', () => {
    expect(page).toContain('space-y-4 pb-6');
    expect(page).toContain('lg:col-span-5 space-y-4');
    expect(page).toContain('lg:col-span-7 space-y-4');
    expect(page).not.toContain('space-y-6');
    expect(page).toContain('lg:grid-cols-12 gap-4');
    expect(page).not.toContain('justify-between border-b');
  });
  it('cards use hairline token, no neutral --border lines', () => {
    expect(page).toContain('border-[var(--hairline)]');
    expect(page).not.toContain('border-[var(--border)]');
    const css = read('src/app/globals.css');
    expect(css).toContain('--hairline: #d9e7de');
    expect(css).toContain('--hairline: #22362b');
  });
  it('backup is one grouped list with inset dividers', () => {
    expect(page).toContain('ml-12 my-4 border-t border-[var(--hairline)]');
    for (const f of ['GoogleDriveBackupSection','LocalFileBackupSection','CloudflareBackupSection']) {
      const src = read(`src/components/profile/${f}.tsx`);
      expect(src).toContain('embedded?: boolean');
      expect(src).not.toContain('border-[var(--border)]');
    }
    expect(page.match(/embedded/g)?.length).toBeGreaterThanOrEqual(3);
  });
  it('help divider inset from text start', () => {
    expect(page).toContain('before:left-8');
    expect(page).toContain('before:bg-[var(--hairline)]');
  });
});
