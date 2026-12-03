/**
 * Live Pro — Manhattan/Worm series builders (pure helpers behind
 * the viewer page's Graphs tab).
 */
import { describe, expect, it } from 'vitest';
import { crrRrrSeries, dlsParSeries, manhattanSeries, wormSeries } from '../domain/live/chartSeries';
import type { LiveInningsSummary, LiveOverSummary } from '../domain/live/types';

function summary(over: Partial<LiveInningsSummary> = {}): LiveInningsSummary {
  return {
    inningsNumber: 1,
    team: 'Alpha',
    bowlingTeam: 'Beta',
    runs: 0,
    wickets: 0,
    oversText: '0.0',
    ballsBowled: 0,
    batting: [],
    bowling: [],
    extras: { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0, penalties: 0 },
    fallOfWickets: [],
    partnerships: [],
    yetToBat: [],
    feed: [],
    overs: [],
    winPctByOver: null,
    batterOvers: null,
    keyMoments: null,
    ...over,
  };
}

const ov = (over: number, runs: number, wickets = 0): LiveOverSummary => ({
  over,
  runs,
  wickets,
  balls: [],
  bowler: null,
});

describe('manhattanSeries', () => {
  it('builds per-over points with running cumulative totals', () => {
    const series = manhattanSeries([
      summary({ overs: [ov(1, 10), ov(2, 5, 1), ov(3, 12)] }),
    ]);
    expect(series).toHaveLength(1);
    expect(series[0].team).toBe('Alpha');
    expect(series[0].points).toEqual([
      { over: 1, runs: 10, wickets: 0, cumulative: 10 },
      { over: 2, runs: 5, wickets: 1, cumulative: 15 },
      { over: 3, runs: 12, wickets: 0, cumulative: 27 },
    ]);
  });

  it('keeps both innings separate, including a partial second-innings over', () => {
    const series = manhattanSeries([
      summary({ inningsNumber: 1, team: 'Alpha', overs: [ov(1, 10), ov(2, 5, 1), ov(3, 12)] }),
      summary({ inningsNumber: 2, team: 'Beta', overs: [ov(1, 8), ov(2, 4)] }),
    ]);
    expect(series).toHaveLength(2);
    expect(series[1].inningsNumber).toBe(2);
    expect(series[1].points).toEqual([
      { over: 1, runs: 8, wickets: 0, cumulative: 8 },
      { over: 2, runs: 4, wickets: 0, cumulative: 12 },
    ]);
  });

  it('sorts overs ascending even when the snapshot lists them out of order', () => {
    const series = manhattanSeries([summary({ overs: [ov(3, 12), ov(1, 10), ov(2, 5)] })]);
    expect(series[0].points.map((p) => p.over)).toEqual([1, 2, 3]);
    expect(series[0].points.map((p) => p.cumulative)).toEqual([10, 15, 27]);
  });

  it('skips innings without over data (v1 documents, unstarted innings)', () => {
    const v1Shaped = summary();
    delete (v1Shaped as Partial<LiveInningsSummary>).overs;
    expect(manhattanSeries([v1Shaped, summary({ overs: [] })])).toEqual([]);
    expect(manhattanSeries([])).toEqual([]);
  });
});

describe('crrRrrSeries (Phase 2)', () => {
  const sixSingles = ['1', '1', '1', '1', '1', '1'];
  const ovBalls = (over: number, runs: number, wickets: number, balls: string[]): LiveOverSummary => ({
    over,
    runs,
    wickets,
    balls,
    bowler: null,
  });

  // Bug Hunt 5 (B5-5): these fixtures now carry the ballsBowled
  // the builder always writes. They previously relied on the
  // token-counting fallback (ballsBowled 0), which the fix
  // removed — without a trustworthy total the series yield no
  // points rather than token-derived ones. The asserted values
  // are unchanged: the structural counts equal the token counts
  // for these rows.

  it('rates each over end from cumulative runs and balls actually bowled', () => {
    const inn = summary({
      inningsNumber: 2,
      ballsBowled: 18,
      overs: [
        ovBalls(1, 12, 0, sixSingles),
        ovBalls(2, 6, 1, sixSingles),
        // A wide in over 3: 7 tokens, 6 legal balls, 7 runs.
        ovBalls(3, 7, 0, ['wd', '1', '1', '1', '1', '1', '1']),
      ],
    });
    const points = crrRrrSeries(inn, 101, 10);
    expect(points).toEqual([
      { over: 1, crr: 12, rrr: 9.89 },
      { over: 2, crr: 9, rrr: 10.38 },
      { over: 3, crr: 8.33, rrr: 10.86 },
    ]);
  });

  it('drops the required rate to 0 once the target is reached', () => {
    const inn = summary({
      inningsNumber: 2,
      ballsBowled: 12,
      overs: [ovBalls(1, 30, 0, sixSingles), ovBalls(2, 25, 0, sixSingles)],
    });
    const points = crrRrrSeries(inn, 50, 10);
    expect(points[points.length - 1].rrr).toBe(0);
  });

  it('skips a penalty-only over with no legal ball and tolerates missing overs', () => {
    const inn = summary({
      inningsNumber: 2,
      ballsBowled: 6,
      overs: [ovBalls(1, 5, 0, []), ovBalls(2, 10, 0, sixSingles)],
    });
    const points = crrRrrSeries(inn, 101, 10);
    expect(points.map((p) => p.over)).toEqual([2]);
    expect(crrRrrSeries(summary({ inningsNumber: 2 }), 101, 10)).toEqual([]);
  });
});

describe('dlsParSeries (Phase 2)', () => {
  const ovRow = (over: number, wickets: number): LiveOverSummary => ({
    over,
    runs: 8,
    wickets,
    balls: ['1', '1', '1', '1', '1', '1'],
    bowler: null,
  });

  it('ends at the known par for 150 in a T20 after 10 overs, 2 down', () => {
    const wickets = [0, 0, 1, 0, 0, 1, 0, 0, 0, 0];
    const inn = summary({
      inningsNumber: 2,
      ballsBowled: 60,
      overs: wickets.map((w, i) => ovRow(i + 1, w)),
    });
    const points = dlsParSeries(inn, 150, 20);
    expect(points).toHaveLength(10);
    expect(points[points.length - 1]).toEqual({ over: 10, par: 68 });
  });

  it('never decreases as the chase progresses', () => {
    const inn = summary({
      inningsNumber: 2,
      ballsBowled: 60,
      overs: [0, 1, 0, 2, 0, 0, 1, 0, 0, 0].map((w, i) => ovRow(i + 1, w)),
    });
    const points = dlsParSeries(inn, 180, 20);
    for (let i = 1; i < points.length; i++) {
      expect(points[i].par).toBeGreaterThanOrEqual(points[i - 1].par);
    }
  });

  it('is empty without over data', () => {
    expect(dlsParSeries(summary({ inningsNumber: 2 }), 150, 20)).toEqual([]);
  });
});

describe('wormSeries', () => {
  it('anchors at (0, 0) and follows the cumulative line', () => {
    const series = wormSeries([summary({ overs: [ov(1, 10), ov(2, 5, 1), ov(3, 12)] })]);
    expect(series).toHaveLength(1);
    expect(series[0].points).toEqual([
      { over: 0, cumulative: 0 },
      { over: 1, cumulative: 10 },
      { over: 2, cumulative: 15 },
      { over: 3, cumulative: 27 },
    ]);
  });

  it('a partial chase over extends the line only as far as it has been bowled', () => {
    const series = wormSeries([
      summary({ inningsNumber: 1, team: 'Alpha', overs: [ov(1, 10), ov(2, 5), ov(3, 12)] }),
      summary({ inningsNumber: 2, team: 'Beta', overs: [ov(1, 8), ov(2, 4)] }),
    ]);
    expect(series[1].points).toEqual([
      { over: 0, cumulative: 0 },
      { over: 1, cumulative: 8 },
      { over: 2, cumulative: 12 },
    ]);
  });

  it('skips innings without over data', () => {
    expect(wormSeries([summary({ overs: [] })])).toEqual([]);
  });
});
