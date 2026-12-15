/**
 * TAIMUR 2026-12-14: the wicket count is permanently red on the
 * main score surfaces and flashes in place only when a wicket falls.
 * Mounting with an existing count and undoing a wicket stay quiet.
 */
import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  shouldFlashWicket,
  WicketFlashNumber,
  WICKET_FLASH_DURATION_SECONDS,
} from '../components/scoring/WicketFlashNumber';

const root = join(__dirname, '..', '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const occurrences = (source: string, needle: string) => source.split(needle).length - 1;

describe('Wicket colour + fall flash', () => {
  it('flashes only on an increment, never on mount or undo', () => {
    expect(shouldFlashWicket(null, 4)).toBe(false);
    expect(shouldFlashWicket(3, 4)).toBe(true);
    expect(shouldFlashWicket(4, 4)).toBe(false);
    expect(shouldFlashWicket(4, 3)).toBe(false);
    expect(WICKET_FLASH_DURATION_SECONDS).toBe(0.6);
  });

  it('renders the permanent rose digit through the existing MotionNumber roll', () => {
    const html = renderToStaticMarkup(
      <WicketFlashNumber testId="main-score-wickets" value={4} className="font-black" />,
    );
    expect(html).toContain('data-testid="main-score-wickets"');
    expect(html).toContain('data-wicket-flash="increment-only"');
    expect(html).toContain('text-rose-400');
    expect(html).toContain('>4<');

    const component = read('src/components/scoring/WicketFlashNumber.tsx');
    expect(component).toContain('<MotionNumber value={value} />');
    expect(component).toContain('useReducedMotion()');
    expect(component).toContain('WICKET_FLASH_COLORS.base');
    expect(component).toContain('WICKET_FLASH_COLORS.peak');
    expect(component).toContain('scale: [1, 1.18, 1]');
  });

  it('uses the red flash digit in both scoring hero copies', () => {
    const score = read('src/app/matches/score/[matchId]/client.tsx');
    expect(occurrences(score, '<WicketFlashNumber')).toBe(2);
    expect(occurrences(score, 'testId="main-score-wickets"')).toBe(2);
    expect(occurrences(score, 'value={inn.totalWickets}')).toBe(2);
    expect(score).not.toContain(
      'data-testid="main-score-wickets" className="font-black text-3xl sm:text-4xl tracking-tight text-white',
    );
    expect(score).not.toContain(
      'data-testid="main-score-wickets" className="font-black text-4xl sm:text-5xl lg:text-6xl tracking-tight text-white',
    );
  });

  it('keeps Summary scorebug wickets red in both innings', () => {
    const summary = read('src/app/matches/summary/[matchId]/client.tsx');
    expect(occurrences(summary, 'data-testid="summary-score-wickets"')).toBe(2);
    expect(occurrences(summary, 'text-base font-bold text-rose-400 leading-none')).toBe(2);
  });

  it('uses the same red flash digit in the Live broadcast hero', () => {
    const live = read('src/app/live/[matchId]/client.tsx');
    // Bug Hunt 8 H6: keyed by match+innings so an undo across
    // the innings break remounts instead of flashing.
    expect(live).toContain(
      '<WicketFlashNumber key={`${matchId}-${heroInn.inningsNumber}`} testId="live-score-wickets" value={heroInn.wickets} />',
    );
  });
});
