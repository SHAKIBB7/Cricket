/**
 * Live Pro — Manhattan/Worm series builders (pure helpers behind
 * the viewer page's Graphs tab).
 */
import { describe, expect, it } from 'vitest';
import { manhattanSeries, wormSeries } from '../domain/live/chartSeries';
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
