/**
 * Live expiry tiers + Sentry skew filter (2026-12-20).
 * TAIMUR approved: 45 min → Paused, overs-based cap → ended,
 * scorer heartbeat, query window, Sentry filter for
 * auto-recovered version-skew (CRICKET-SCORER-PRO-1).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  LIVE_MAX_CAP_MS,
  LIVE_PAUSED_AFTER_MS,
  isLiveNow,
  isLiveVisible,
  liveCapMs,
  liveDocOvers,
  liveFreshness,
  liveMinutesAgo,
  tournamentFreshness,
} from '@/domain/live/liveFreshness';
import { shouldDropSentryEvent } from '@/infrastructure/monitoring/sentryClient';

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;

function doc(ageMs: number, over: Record<string, unknown> = {}) {
  return {
    status: 'live',
    updatedAtMs: NOW - ageMs,
    formatLabel: 'T20',
    current: { totalOvers: 20 },
    ...over,
  };
}

describe('liveCapMs formula', () => {
  it('matches the approved table', () => {
    expect(liveCapMs(6)).toBe(2 * HOUR);
    expect(liveCapMs(10)).toBe(2.5 * HOUR);
    expect(liveCapMs(20)).toBe(4 * HOUR);
    expect(liveCapMs(50)).toBe(8.5 * HOUR);
    expect(LIVE_MAX_CAP_MS).toBe(8.5 * HOUR);
  });
  it('clamps overs at 50 and defaults unknown to the T20 cap', () => {
    expect(liveCapMs(100)).toBe(8.5 * HOUR);
    expect(liveCapMs(null)).toBe(4 * HOUR);
    expect(liveCapMs(undefined)).toBe(4 * HOUR);
    expect(liveCapMs(0)).toBe(4 * HOUR);
  });
});

describe('liveDocOvers', () => {
  it('prefers current.totalOvers, falls back to the format label', () => {
    expect(liveDocOvers(doc(0))).toBe(20);
    expect(liveDocOvers({ formatLabel: 'T10' })).toBe(10);
    expect(liveDocOvers({ formatLabel: 'ODI · 50 overs' })).toBe(50);
    expect(liveDocOvers({ formatLabel: '6 overs' })).toBe(6);
    expect(liveDocOvers({ formatLabel: 'Powerplay' })).toBeNull();
    expect(liveDocOvers({})).toBeNull();
  });
});

describe('liveFreshness tiers', () => {
  it('live under 45 min, paused 45 min..cap, ended past cap (T20 = 4h)', () => {
    expect(LIVE_PAUSED_AFTER_MS).toBe(45 * MIN);
    expect(liveFreshness(doc(0), NOW)).toBe('live');
    expect(liveFreshness(doc(44 * MIN), NOW)).toBe('live');
    expect(liveFreshness(doc(45 * MIN), NOW)).toBe('paused');
    expect(liveFreshness(doc(3 * HOUR), NOW)).toBe('paused');
    expect(liveFreshness(doc(4 * HOUR - 1), NOW)).toBe('paused');
    expect(liveFreshness(doc(4 * HOUR), NOW)).toBe('ended');
    expect(liveFreshness(doc(24 * HOUR), NOW)).toBe('ended');
  });
  it('cap scales with overs: 6ov ends at 2h, ODI still paused at 6h', () => {
    const six = { formatLabel: '6 overs', current: { totalOvers: 6 } };
    expect(liveFreshness(doc(2 * HOUR - 1, six), NOW)).toBe('paused');
    expect(liveFreshness(doc(2 * HOUR, six), NOW)).toBe('ended');
    const odi = { formatLabel: 'ODI · 50 overs', current: { totalOvers: 50 } };
    expect(liveFreshness(doc(6 * HOUR, odi), NOW)).toBe('paused');
    expect(liveFreshness(doc(8.5 * HOUR, odi), NOW)).toBe('ended');
  });
  it('completed / missing / forged-future docs are never pinned live', () => {
    expect(liveFreshness(doc(0, { status: 'completed' }), NOW)).toBe('ended');
    expect(liveFreshness({ status: 'live' }, NOW)).toBe('ended');
    expect(liveFreshness(doc(-HOUR), NOW)).toBe('live'); // clamped to now
    expect(isLiveNow(doc(10 * MIN), NOW)).toBe(true);
    expect(isLiveNow(doc(50 * MIN), NOW)).toBe(false);
    expect(isLiveVisible(doc(50 * MIN), NOW)).toBe(true);
    expect(isLiveVisible(doc(5 * HOUR), NOW)).toBe(false);
  });
  it('minutes-ago for the paused line', () => {
    expect(liveMinutesAgo(doc(50 * MIN), NOW)).toBe(50);
    expect(liveMinutesAgo(doc(-5 * MIN), NOW)).toBe(0);
  });
  it('tournament badge: live wins over paused, ended is nothing', () => {
    const docs = [
      { ...doc(50 * MIN), tournamentName: 'Cup' },
      { ...doc(5 * MIN), tournamentName: 'Cup' },
      { ...doc(50 * MIN), tournamentName: 'League' },
      { ...doc(9 * HOUR), tournamentName: 'Old' },
    ];
    expect(tournamentFreshness(docs, 'Cup', NOW)).toBe('live');
    expect(tournamentFreshness(docs, 'League', NOW)).toBe('paused');
    expect(tournamentFreshness(docs, 'Old', NOW)).toBeNull();
    expect(tournamentFreshness(docs, 'Missing', NOW)).toBeNull();
  });
});

describe('wiring pins (source-level, same idiom as other live pins)', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

  it('viewer list query ranges on updatedAtMs so stale docs cannot crowd limit-50', () => {
    const s = read('src/infrastructure/live/LiveWatchService.ts');
    expect(s).toContain("where('updatedAtMs', '>', Date.now() - LIVE_MAX_CAP_MS)");
    expect(s).toContain("orderBy('updatedAtMs', 'desc')");
    expect(s).toContain("d.status === 'live'");
  });

  it('scorer heartbeat timer runs while Go Live is on and stops on completion', () => {
    const s = read('src/app/matches/score/[matchId]/client.tsx');
    expect(s).toContain('Scorer heartbeat (live expiry, 2026-12-20)');
    expect(s).toContain('}, 5 * 60 * 1000);');
    expect(s).toContain("sc.status === 'COMPLETED' || sc.status === 'ABANDONED'");
    const pub = read('src/infrastructure/live/LivePublishService.ts');
    expect(pub).toContain('const HEARTBEAT_REFRESH_MS = 10 * 60 * 1000;');
  });

  it('gold LIVE only on the true-live tier; paused is muted slate everywhere', () => {
    for (const p of [
      'src/components/live/LiveNowSectionLive.tsx',
      'src/components/live/FollowedTournamentsSectionLive.tsx',
      'src/components/live/PublicTournamentsList.tsx',
      'src/app/live/[matchId]/client.tsx',
    ]) {
      const s = read(p);
      expect(s, p).toContain("live_paused_badge");
      expect(s, p).toContain('bg-slate-500');
      expect(s, p).not.toContain('LIVE_STALE_AFTER_MS');
    }
  });
});

describe('Sentry version-skew filter', () => {
  const skewEvent = {
    exception: {
      values: [
        {
          type: 'TypeError',
          value: "undefined is not an object (evaluating 'e[t].call')",
          stacktrace: {
            frames: [
              { filename: 'app:///_next/static/chunks/app/matches/new/page-abc.js' },
            ],
          },
        },
      ],
    },
  };

  it('drops the CRICKET-SCORER-PRO-1 auto-recovered skew pattern', () => {
    expect(shouldDropSentryEvent(skewEvent)).toBe(true);
    expect(
      shouldDropSentryEvent({
        exception: { values: [{ type: 'ChunkLoadError', value: 'Loading chunk 42 failed' }] },
      }),
    ).toBe(true);
  });

  it('keeps real errors alerting, including the same message from app code', () => {
    expect(
      shouldDropSentryEvent({
        exception: {
          values: [
            {
              type: 'TypeError',
              value: "undefined is not an object (evaluating 'e[t].call')",
              stacktrace: { frames: [{ filename: 'app:///src/domain/scoring.ts' }] },
            },
          ],
        },
      }),
    ).toBe(false);
    expect(
      shouldDropSentryEvent({
        exception: { values: [{ type: 'Error', value: 'Firestore permission-denied' }] },
      }),
    ).toBe(false);
    expect(shouldDropSentryEvent({})).toBe(false);
  });

  it('is wired as beforeSend in the client init', () => {
    const s = readFileSync(
      join(process.cwd(), 'src/infrastructure/monitoring/sentryClient.ts'),
      'utf8',
    );
    expect(s).toContain('beforeSend: (event) => (shouldDropSentryEvent(event) ? null : event)');
  });
});

describe('Home horizontal-shift guard (TAIMUR screenshot 2026-12-20)', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
  it('html+body overflow-x clip in globals and critical inline CSS', () => {
    const css = read('src/app/globals.css');
    expect(css).toContain('html,\nbody {\n  overflow-x: hidden;\n  overflow-x: clip;\n}');
    expect(read('src/app/layout.tsx')).toContain(
      'html, body { overflow-x: hidden; overflow-x: clip; }',
    );
  });
  it('transition content container clips the slide layer horizontally', () => {
    expect(read('src/components/layout/Navigation.tsx')).toContain(
      'relative flex-1 overflow-x-clip',
    );
  });
});
