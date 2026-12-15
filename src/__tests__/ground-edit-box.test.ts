import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Ground name edit box (2026-12-14, TAIMUR screenshot): the edit input
 * was squeezed beside Save/Cancel/Clear Filter — "Unnamed Ground"
 * showed only "ned Ground". Enterprise form pattern pinned here:
 * full-width input on its own row (visible label, 44px, 16px),
 * actions row below (Save primary, Cancel ghost, Clear destructive
 * separated), same pattern swept to Match Centre venue edit,
 * batsman/bowler rename and profile name edit.
 */

const read = (p: string) => fs.readFileSync(path.resolve(process.cwd(), p), 'utf-8');
const newMatch = read('src/app/matches/new/page.tsx');
const center = read('src/app/matches/center/[matchId]/client.tsx');
const batsman = read('src/components/modals/BatsmanProfileModal.tsx');
const bowler = read('src/components/modals/BowlerProfileModal.tsx');
const profile = read('src/app/profile/page.tsx');

describe('ground edit box — New Match', () => {
  it('edit input is full-width on its own row with a paired visible label', () => {
    expect(newMatch).toContain('htmlFor="ground-name-edit"');
    expect(newMatch).toContain('id="ground-name-edit"');
    expect(newMatch).toContain('input-field w-full min-h-[44px] px-3.5 text-base font-bold');
  });

  it('no squeezed inline edit row remains', () => {
    expect(newMatch).not.toContain('input-field text-body-small py-1 px-2.5');
  });

  it('actions are 44px and Clear is separated + correctly labelled', () => {
    expect(newMatch).toContain("tr('newm_clear_ground', 'Clear')");
    expect(newMatch).not.toContain("tr('history_clear_filter', 'Clear')");
    expect(newMatch).toContain('min-h-[44px] px-2 ml-auto rounded-lg text-red-500');
    expect(newMatch).toContain('min-h-[44px] px-4 bg-emerald-600');
  });

  it('Enter saves, Escape cancels', () => {
    expect(newMatch).toContain("handleConfirmGround();"); // Bug Hunt 8 T14 preventDefault first
    expect(newMatch).toContain("if (e.key === 'Escape')");
  });

  it('maps-unavailable amber line from v2.3.50 stays intact', () => {
    expect(newMatch).toContain('newm_maps_unavailable');
  });
});

describe('same squeezed pattern swept elsewhere', () => {
  it('Match Centre venue edit: full-width input, actions below', () => {
    expect(center).toContain('input-field w-full min-h-[44px] px-3.5 text-base');
    expect(center).not.toContain('input-field text-caption py-1 px-2');
  });

  it.each([
    ['batsman', batsman],
    ['bowler', bowler],
  ])('%s rename: full-width 44px input, 44px actions', (_name, src) => {
    expect(src).toContain('min-h-[44px] text-base font-bold text-white');
    expect(src).not.toContain('max-w-xs sm:max-w-sm');
    expect(src).toContain('font-bold min-h-[44px] px-4 rounded-lg text-sm');
  });

  it('profile name edit: full-width input, labelled 44px actions', () => {
    expect(profile).toContain('px-3.5 min-h-[44px] rounded-lg text-base');
    expect(profile).toContain('min-h-[44px] px-4 bg-emerald-600');
    expect(profile).not.toContain('font-bold p-1.5 rounded-lg flex items-center justify-center text-caption');
  });
});
