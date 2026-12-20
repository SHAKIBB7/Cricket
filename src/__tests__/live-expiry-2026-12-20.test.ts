/**
 * Live expiry + Sentry skew filter (2026-12-20).
 * TAIMUR first approved 45 min → Paused with an overs cap, then
 * the same day chose the hard-off: 45 min without an update =
 * live fully OFF. Plus scorer heartbeat, query window, live
 * start stamp, and the Sentry filter for auto-recovered
 * version-skew (CRICKET-SCORER-PRO-1).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  LIVE_MAX_CAP_MS,
  LIVE_OFF_AFTER_MS,
  isLiveNow,
  isLiveVisible,
  liveCapMs,
  liveDocOvers,
  liveFreshness,
  liveMinutesAgo,
  liveSinceTimeLabel,
  tournamentFreshness,
  tournamentLiveSinceMs,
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

describe('liveFreshness 45-min hard-off', () => {
  it('live under 45 min, fully ended at 45 min regardless of overs', () => {
    expect(LIVE_OFF_AFTER_MS).toBe(45 * MIN);
    expect(liveFreshness(doc(0), NOW)).toBe('live');
    expect(liveFreshness(doc(44 * MIN), NOW)).toBe('live');
    expect(liveFreshness(doc(45 * MIN - 1), NOW)).toBe('live');
    expect(liveFreshness(doc(45 * MIN), NOW)).toBe('ended');
    expect(liveFreshness(doc(3 * HOUR), NOW)).toBe('ended');
    const odi = { formatLabel: 'ODI · 50 overs', current: { totalOvers: 50 } };
    expect(liveFreshness(doc(50 * MIN, odi), NOW)).toBe('ended');
    const six = { formatLabel: '6 overs', current: { totalOvers: 6 } };
    expect(liveFreshness(doc(44 * MIN, six), NOW)).toBe('live');
  });
  it('completed / missing / forged-future docs are never pinned live', () => {
    expect(liveFreshness(doc(0, { status: 'completed' }), NOW)).toBe('ended');
    expect(liveFreshness({ status: 'live' }, NOW)).toBe('ended');
    expect(liveFreshness(doc(-HOUR), NOW)).toBe('live'); // clamped to now
    expect(isLiveNow(doc(10 * MIN), NOW)).toBe(true);
    expect(isLiveNow(doc(50 * MIN), NOW)).toBe(false);
    expect(isLiveVisible(doc(10 * MIN), NOW)).toBe(true);
    expect(isLiveVisible(doc(50 * MIN), NOW)).toBe(false);
  });
  it('minutes-ago for the ended line', () => {
    expect(liveMinutesAgo(doc(50 * MIN), NOW)).toBe(50);
    expect(liveMinutesAgo(doc(-5 * MIN), NOW)).toBe(0);
  });
  it('tournament badge: any live doc wins, stale is nothing', () => {
    const docs = [
      { ...doc(50 * MIN), tournamentName: 'Cup' },
      { ...doc(5 * MIN), tournamentName: 'Cup' },
      { ...doc(50 * MIN), tournamentName: 'League' },
    ];
    expect(tournamentFreshness(docs, 'Cup', NOW)).toBe('live');
    expect(tournamentFreshness(docs, 'League', NOW)).toBeNull();
    expect(tournamentFreshness(docs, 'Missing', NOW)).toBeNull();
  });
  it('live-since: earliest live start per tournament, honest nulls', () => {
    const docs = [
      { ...doc(5 * MIN), tournamentName: 'Cup', startedAt: new Date(NOW - 30 * MIN).toISOString() },
      { ...doc(5 * MIN), tournamentName: 'Cup', startedAt: new Date(NOW - 90 * MIN).toISOString() },
      { ...doc(50 * MIN), tournamentName: 'Cup', startedAt: new Date(NOW - 3 * HOUR).toISOString() },
      { ...doc(5 * MIN), tournamentName: 'League', startedAt: 'not-a-date' },
    ];
    expect(tournamentLiveSinceMs(docs, 'Cup', NOW)).toBe(NOW - 90 * MIN);
    expect(tournamentLiveSinceMs(docs, 'League', NOW)).toBeNull();
    expect(liveSinceTimeLabel(new Date(NOW - 30 * MIN).toISOString(), 'en', NOW)).toMatch(/\d/);
    expect(liveSinceTimeLabel('not-a-date', 'en', NOW)).toBeNull();
    expect(liveSinceTimeLabel(new Date(NOW + HOUR).toISOString(), 'en', NOW)).toBeNull();
    expect(liveSinceTimeLabel(null, 'bn', NOW)).toBeNull();
  });
});

describe('wiring pins (source-level, same idiom as other live pins)', () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

  it('viewer list query ranges on updatedAtMs so stale docs cannot crowd limit-50', () => {
    const s = read('src/infrastructure/live/LiveWatchService.ts');
    expect(s).toContain("where('updatedAtMs', '>', Date.now() - LIVE_OFF_AFTER_MS)");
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

  it('no Paused presentation anywhere; live-since line on the cards', () => {
    for (const p of [
      'src/components/live/LiveNowSectionLive.tsx',
      'src/components/live/FollowedTournamentsSectionLive.tsx',
      'src/components/live/PublicTournamentsList.tsx',
      'src/app/live/[matchId]/client.tsx',
      'src/app/live/[matchId]/umpire/client.tsx',
      'src/app/live/tournament/[key]/client.tsx',
    ]) {
      const s = read(p);
      expect(s, p).not.toContain('live_paused');
      expect(s, p).not.toContain('isPaused');
    }
    for (const p of [
      'src/components/live/LiveNowSectionLive.tsx',
      'src/components/live/FollowedTournamentsSectionLive.tsx',
      'src/components/live/PublicTournamentsList.tsx',
      'src/app/live/[matchId]/client.tsx',
      'src/app/live/tournament/[key]/client.tsx',
    ]) {
      expect(read(p), p).toContain("live_since");
    }
    expect(read('src/i18n/en.ts')).not.toContain('live_paused');
    expect(read('src/i18n/bn.ts')).not.toContain('live_paused');
  });

  it('live start stamps into startedAt, preserved, reset on unpublish', () => {
    const pub = read('src/infrastructure/live/LivePublishService.ts');
    expect(pub).toContain("const LIVE_STARTED_AT_KEY_PREFIX = 'csp:liveStartedAt:';");
    expect(pub).toContain('startedAt: liveStartedAtFor(matchId)');
    expect(pub).toContain('clearLiveStartedAt(matchId)');
    // Rules admit the future field; the client does not write it yet.
    expect(read('firestore.rules')).toContain("'liveStartedAtMs'");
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
