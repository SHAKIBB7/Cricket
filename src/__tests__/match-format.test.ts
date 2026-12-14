import { describe, expect, it } from 'vitest';
import { formatNameForOvers } from '../domain/cricket/matchFormat';

describe('formatNameForOvers (TAIMUR naming list 2026-12-14)', () => {
  it('named formats', () => {
    expect(formatNameForOvers(6)).toEqual({ name: 'Powerplay', named: true });
    expect(formatNameForOvers(10)).toEqual({ name: 'T10', named: true });
    expect(formatNameForOvers(15)).toEqual({ name: 'Super Ninety', named: true });
    expect(formatNameForOvers(20)).toEqual({ name: 'T20', named: true });
    expect(formatNameForOvers(50)).toEqual({ name: 'ODI', named: true });
  });
  it('generic T{n} fallback — no overs is nameless', () => {
    for (const n of [1, 5, 7, 8, 12, 16, 25, 30, 40, 90]) {
      expect(formatNameForOvers(n)).toEqual({ name: `T${n}`, named: false });
    }
  });
});
