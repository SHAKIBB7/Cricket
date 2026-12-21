/**
 * Over timeline (TAIMUR, 2026-12-21): bottom of the full
 * scoreboard — per over: total runs, ball-by-ball, bowler
 * short name (first three letters).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  buildOverTimeline,
  bowlerShortName,
} from '@/components/scoring/overTimeline';
import type { InningsData } from '@/domain/cricket/types';

function innings(partial: Partial<InningsData>): InningsData {
  return {
    inningsNumber: 1,
    team: 'HUNGRY XI',
    bowlingTeam: 'PASASH',
    totalRuns: 0,
    totalWickets: 0,
    totalBalls: 0,
    oversString: '0.0',
    wideRuns: 0,
    nbRuns: 0,
    byeRuns: 0,
    lbRuns: 0,
    penaltyRuns: 0,
    penaltyRunsAgainst: 0,
    players: [],
    bowlers: [],
    fallOfWickets: [],
    pastPartnerships: [],
    currentPartnership: { runs: 0, balls: 0, batter1: '', batter2: '' } as unknown as InningsData['currentPartnership'],
    thisOverLog: [],
    strikerIdx: 0,
    nonStrikerIdx: 1,
    currentBowlerIdx: 0,
    nextPlayerIdx: 2,
    lastCompletedOverBowlerIdx: -1,
    isOverComplete: false,
    isFreeHit: false,
    ...partial,
  } as InningsData;
}

function bowler(name: string, overHistory: { overNumber: number; log: string[] }[]) {
  return {
    id: `b-${name}`,
    name,
    ballsBowled: 0,
    maidens: 0,
    runs: 0,
    wickets: 0,
    overHistory,
  };
}

describe('bowlerShortName — first three letters', () => {
  it('takes the first three letters, uppercased', () => {
    expect(bowlerShortName('ALAMIN')).toBe('ALA');
    expect(bowlerShortName('Rakibul')).toBe('RAK');
  });

  it('uses only the first word', () => {
    expect(bowlerShortName('MD RAKIB')).toBe('MD');
  });

  it('is grapheme-safe for Bengali names', () => {
    const short = bowlerShortName('আলামিন');
    expect(short).toBe('আলামি');
    expect(short).not.toContain('�');
  });

  it('handles empty names', () => {
    expect(bowlerShortName('')).toBe('—');
  });
});

describe('buildOverTimeline', () => {
  it('lists completed overs with totals, balls and bowler short', () => {
    const inn = innings({
      totalBalls: 12,
      isOverComplete: true,
      thisOverLog: ['1', '1', '0', 'W', '2', '1'],
      bowlers: [
        bowler('ALAMIN', [{ overNumber: 1, log: ['4', '1', '0', '6', '1', 'W'] }]),
        bowler('RAKIB', [{ overNumber: 2, log: ['1', '1', '0', 'W', '2', '1'] }]),
      ] as InningsData['bowlers'],
    });
    const timeline = buildOverTimeline(inn);
    expect(timeline).toHaveLength(2);
    expect(timeline[0]).toMatchObject({
      over: 1,
      bowlerShorts: ['ALA'],
      balls: ['4', '1', '0', '6', '1', 'W'],
      runs: 12,
      wickets: 1,
      isCurrent: false,
    });
    expect(timeline[1]).toMatchObject({ over: 2, bowlerShorts: ['RAK'], runs: 5, wickets: 1 });
  });

  it('includes the incomplete current over', () => {
    const inn = innings({
      totalBalls: 9,
      thisOverLog: ['2', 'Wd', '4'],
      currentBowlerIdx: 1,
      bowlers: [
        bowler('ALAMIN', [{ overNumber: 1, log: ['0', '0', '1', '0', '0', '1'] }]),
        bowler('RAKIB', []),
      ] as InningsData['bowlers'],
    });
    const timeline = buildOverTimeline(inn);
    expect(timeline).toHaveLength(2);
    // 2 + wide(1) + 4 = 7
    expect(timeline[1]).toMatchObject({
      over: 2,
      bowlerShorts: ['RAK'],
      balls: ['2', 'Wd', '4'],
      runs: 7,
      isCurrent: true,
    });
  });

  it('counts extras and run-out runs in the over total', () => {
    const inn = innings({
      totalBalls: 6,
      isOverComplete: true,
      bowlers: [
        bowler('HIMO', [
          { overNumber: 1, log: ['Nb2', 'B1', 'LB2', '2+W', '0', '1', '0'] },
        ]),
      ] as InningsData['bowlers'],
    });
    const [entry] = buildOverTimeline(inn);
    // Nb2 = 1+2, B1 = 1, LB2 = 2, 2+W = 2, then 0+1+0
    expect(entry.runs).toBe(9);
    expect(entry.wickets).toBe(1);
  });

  it('merges a split over into one row with both bowlers', () => {
    const inn = innings({
      totalBalls: 6,
      isOverComplete: true,
      bowlers: [
        bowler('ALAMIN', [{ overNumber: 1, log: ['1', '0', '4'] }]),
        bowler('RAKIB', [{ overNumber: 1, log: ['W', '2', '1'] }]),
      ] as InningsData['bowlers'],
    });
    const timeline = buildOverTimeline(inn);
    expect(timeline).toHaveLength(1);
    expect(timeline[0].bowlerShorts).toEqual(['ALA', 'RAK']);
    expect(timeline[0].runs).toBe(8);
    expect(timeline[0].wickets).toBe(1);
  });

  it('does not double-count the boundary over or mark a finished innings current', () => {
    const inn = innings({
      totalBalls: 7,
      thisOverLog: ['3'],
      currentBowlerIdx: 0,
      bowlers: [
        bowler('ALAMIN', [{ overNumber: 1, log: ['1', '1', '1', '1', '1', '1'] }]),
      ] as InningsData['bowlers'],
    });
    const timeline = buildOverTimeline(inn, {}, { isLiveInnings: false });
    expect(timeline).toHaveLength(2);
    expect(timeline[1]).toMatchObject({ over: 2, runs: 3, isCurrent: false });
  });

  it('returns empty for no overs / no innings', () => {
    expect(buildOverTimeline(undefined)).toEqual([]);
    expect(buildOverTimeline(innings({}))).toEqual([]);
  });
});

describe('scoreboard wiring', () => {
  it('renders the timeline at the bottom of IntegratedScoreboard, after Fall of Wickets', () => {
    const src = readFileSync(
      join(process.cwd(), 'src/components/scoring/IntegratedScoreboard.tsx'),
      'utf8'
    );
    const fow = src.indexOf("t('sb_fow'");
    const timeline = src.indexOf('data-testid="over-timeline"');
    expect(fow).toBeGreaterThan(-1);
    expect(timeline).toBeGreaterThan(fow);
    expect(src).toContain('buildOverTimeline');
  });

  it('has EN + BN labels', () => {
    const en = readFileSync(join(process.cwd(), 'src/i18n/en.ts'), 'utf8');
    const bn = readFileSync(join(process.cwd(), 'src/i18n/bn.ts'), 'utf8');
    expect(en).toContain("sb_over_timeline: 'Over Timeline'");
    expect(bn).toContain("sb_over_timeline: 'ওভার টাইমলাইন'");
  });
});
