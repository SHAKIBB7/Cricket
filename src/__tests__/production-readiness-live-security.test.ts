/**
 * Production Readiness Audit 2026-12-16 — Phase 2 (live + security).
 * Probe-proven pins: every test here failed on v2.3.74.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { normalizeLiveMatch } from '../domain/live/normalizeLiveMatch';
import { normalizeLiveTournament } from '../domain/live/tournamentDiscovery';
import { ScorecardHtmlGenerator } from '../features/scoring/pdf/ScorecardHtmlGenerator';

const read = (p: string) =>
  fs.readFileSync(path.resolve(__dirname, '../..', p), 'utf8');

describe('C normalizeLiveMatch deep + caps', () => {
  it('a forged live doc is rebuilt with trusted types and caps', () => {
    const forged: any = {
      matchId: 'm1',
      status: 'live',
      teamA: 'A'.repeat(500),
      teamB: 42,
      tournamentName: 'T'.repeat(500),
      venue: null,
      squads: { teamA: Array.from({ length: 100 }, (_, i) => `P${i}`), teamB: 'nope' },
      pointsTable: Array.from({ length: 100 }, () => ({ team: 'X'.repeat(300), played: '3', won: 1, lost: 0, tied: 0, points: 2, nrr: 'NaN' })),
      formatLabel: 'T20',
      tossText: null,
      innings: [
        null,
        {
          inningsNumber: 1, team: 'Alpha', bowlingTeam: 'Beta',
          runs: '160', wickets: 5, oversText: '20.0', ballsBowled: 120,
          batting: Array.from({ length: 100 }, () => ({ name: 'N'.repeat(300), runs: '50', balls: 30, fours: 4, sixes: 1, sr: 166, out: true, dismissalText: 'c '.repeat(200) })),
          bowling: [null, { name: 'B1', oversText: '4.0', ballsBowled: 24, maidens: 0, runs: 30, wickets: 2, econ: 7.5 }],
          extras: { total: 'x', wides: 3, noBalls: 1, byes: 0, legByes: 0, penalties: 0 },
          fallOfWickets: Array.from({ length: 50 }, () => ({ score: 10, wicket: 1, overText: '2.1', player: 'P'.repeat(300) })),
          partnerships: Array.from({ length: 50 }, () => ({ batter1: 'A', batter2: 'B', runs: 40, balls: 30, active: false })),
          yetToBat: Array.from({ length: 100 }, () => 'Y'.repeat(300)),
          feed: Array.from({ length: 1000 }, () => ({ overText: '1.1', text: 'x'.repeat(1000), kind: 'normal', ts: 1, commentaryEn: 'c'.repeat(2000) })),
          overs: Array.from({ length: 100 }, (_, i) => ({ over: i + 1, runs: 6, wickets: 0, balls: Array.from({ length: 50 }, () => '1'.repeat(100)), bowler: 'B'.repeat(300) })),
          winPctByOver: Array.from({ length: 200 }, () => 50),
          batterOvers: Array.from({ length: 100 }, () => ({ name: 'N', runsByOver: Array.from({ length: 200 }, () => 6) })),
          keyMoments: Array.from({ length: 200 }, () => ({ overText: '1.1', kind: 'wicket', text: 'k'.repeat(1000) })),
          wagon: Array.from({ length: 100 }, () => ({ name: 'N', runsByZone: Array.from({ length: 50 }, () => 4), shotsByZone: [1, 2], shots: 3 })),
        },
      ],
      current: {
        battingTeam: 'Alpha', bowlingTeam: 'Beta', runs: 10, wickets: 0,
        oversText: '2.0', ballsBowled: 12, target: null, crr: 5, reqRate: null,
        runsNeeded: null, ballsLeft: null,
        striker: { name: 'S'.repeat(300), runs: 5, balls: 6, fours: 0, sixes: 0, sr: 83, out: false },
        nonStriker: 'forged', bowler: null,
        recentBalls: Array.from({ length: 50 }, () => '1'),
        feed: Array.from({ length: 100 }, () => ({ overText: '1.1', text: 'ball', kind: 'normal', ts: 1 })),
        overs: [], winPct: 55,
      },
      statusLine: 's'.repeat(1000),
      resultText: null,
      startedAt: '2026-12-16T00:00:00.000Z',
      ownerUid: 'u1',
      updatedAtMs: Date.now() + 10_000_000,
    };
    const doc = normalizeLiveMatch(forged, Date.now());
    expect(doc).not.toBeNull();
    expect(doc!.teamA.length).toBeLessThanOrEqual(80);
    expect(doc!.teamB).toBe('');
    expect(doc!.squads!.teamA.length).toBeLessThanOrEqual(30);
    expect(doc!.squads!.teamB).toEqual([]);
    expect(doc!.pointsTable!.length).toBeLessThanOrEqual(20);
    expect(doc!.pointsTable![0].team.length).toBeLessThanOrEqual(80);
    expect(doc!.pointsTable![0].played).toBe(0);
    expect(doc!.innings).toHaveLength(1);
    const inn = doc!.innings[0];
    expect(inn.runs).toBe(0);
    expect(inn.batting.length).toBeLessThanOrEqual(30);
    expect(inn.batting[0].name.length).toBeLessThanOrEqual(80);
    expect(inn.batting[0].runs).toBe(0);
    expect(inn.bowling).toHaveLength(1);
    expect(inn.extras.total).toBe(0);
    expect(inn.fallOfWickets.length).toBeLessThanOrEqual(20);
    expect(inn.partnerships.length).toBeLessThanOrEqual(20);
    expect(inn.yetToBat.length).toBeLessThanOrEqual(30);
    expect(inn.feed.length).toBeLessThanOrEqual(400);
    expect(inn.feed[0].text.length).toBeLessThanOrEqual(300);
    expect(inn.feed[0].commentaryEn!.length).toBeLessThanOrEqual(500);
    expect(inn.overs.length).toBeLessThanOrEqual(60);
    expect(inn.overs[0].balls.length).toBeLessThanOrEqual(20);
    expect(inn.winPctByOver!.length).toBeLessThanOrEqual(60);
    expect(inn.batterOvers!.length).toBeLessThanOrEqual(30);
    expect(inn.batterOvers![0].runsByOver.length).toBeLessThanOrEqual(60);
    expect(inn.keyMoments!.length).toBeLessThanOrEqual(100);
    expect(inn.wagon!.length).toBeLessThanOrEqual(30);
    expect(inn.wagon![0].runsByZone).toHaveLength(8);
    expect(doc!.current!.striker!.name.length).toBeLessThanOrEqual(80);
    expect(doc!.current!.nonStriker).toBeNull();
    expect(doc!.current!.recentBalls.length).toBeLessThanOrEqual(10);
    expect(doc!.current!.feed.length).toBeLessThanOrEqual(30);
    expect(doc!.statusLine.length).toBeLessThanOrEqual(300);
    expect(doc!.updatedAtMs).toBeLessThanOrEqual(Date.now());
  });

  it('all live-match subscriptions normalize', () => {
    const src = read('src/infrastructure/live/LiveWatchService.ts');
    expect(src.match(/normalizeLiveMatch\(/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it('Home live sections sit behind an error boundary', () => {
    const page = read('src/app/page.tsx');
    expect(page).toContain('SectionErrorBoundary');
    const boundary = read('src/components/common/SectionErrorBoundary.tsx');
    expect(boundary).toContain('getDerivedStateFromError');
    expect(boundary).toContain('reportError');
  });
});

describe('C tournament normalizer nested caps', () => {
  it('caps arrays, strings and matchOvers', () => {
    const doc: any = {
      schemaVersion: 1, tournamentId: 't1', ownerUid: 'u1',
      name: 'N'.repeat(500), format: 'F'.repeat(200), matchOvers: 9999,
      teams: Array.from({ length: 100 }, () => 'T'.repeat(300)),
      fixtures: Array.from({ length: 500 }, (_, i) => ({ id: `f${i}`, round: 1, stage: 'S'.repeat(200), homeTeam: 'H'.repeat(300), venue: 'V'.repeat(500), status: 'scheduled', resultText: 'R'.repeat(500) })),
      standings: Array.from({ length: 100 }, () => ({ team: 'T', played: 1, wins: 1, losses: 0, ties: 0, points: 2, netRunRate: 0.5 })),
      leaders: { batting: Array.from({ length: 50 }, () => ({ name: 'L', team: 'T', value: 1, detail: 'd'.repeat(500) })), bowling: [], mvp: [] },
      squads: Array.from({ length: 100 }, () => ({ team: 'T', players: Array.from({ length: 100 }, () => ({ name: 'P'.repeat(300), matches: 1 })) })),
      updatedAtMs: 1,
    };
    const out = normalizeLiveTournament(doc, Date.now());
    expect(out.name.length).toBeLessThanOrEqual(120);
    expect(out.format.length).toBeLessThanOrEqual(40);
    expect(out.matchOvers).toBeLessThanOrEqual(100);
    expect(out.teams.length).toBeLessThanOrEqual(32);
    expect(out.teams[0].length).toBeLessThanOrEqual(80);
    expect(out.fixtures.length).toBeLessThanOrEqual(200);
    expect(out.fixtures[0].stage.length).toBeLessThanOrEqual(40);
    expect(out.fixtures[0].venue!.length).toBeLessThanOrEqual(120);
    expect(out.fixtures[0].resultText!.length).toBeLessThanOrEqual(200);
    expect(out.standings.length).toBeLessThanOrEqual(32);
    expect(out.leaders.batting.length).toBeLessThanOrEqual(10);
    expect(out.squads!.length).toBeLessThanOrEqual(32);
    expect(out.squads![0].players.length).toBeLessThanOrEqual(30);
    expect(out.squads![0].players[0].name.length).toBeLessThanOrEqual(80);
  });

  it('tournament unpublish has a persistent pending-delete queue; wipe unpublishes tournaments', () => {
    const svc = read('src/infrastructure/live/TournamentPublishService.ts');
    expect(svc).toContain('csp:liveTournamentPendingDeletes');
    expect(svc).toContain('drainPendingTournamentDeletes');
    const wipe = read('src/infrastructure/storage/LocalDatabaseWipe.ts');
    expect(wipe).toContain('unpublishTournament');
  });
});

describe('C builder nested clamps', () => {
  it('buildLiveSnapshot clamps nested names/text', () => {
    const src = read('src/domain/live/buildLiveSnapshot.ts');
    // Nested clamp helper applied beyond the top-level fields.
    expect(src.match(/clampText\(/g)?.length).toBeGreaterThanOrEqual(12);
  });
});

describe('D PDF numeric coercion / escape', () => {
  it('string-typed numeric fields cannot inject HTML', () => {
    const payload = '<script>alert(1)</script>';
    const match: any = {
      id: 'm1', teamA: 'Alpha', teamB: 'Beta', status: 'COMPLETED',
      totalOvers: payload, winner: 'Alpha', margin: payload, marginType: 'RUNS',
      result: '', venue: 'Ground',
      firstInnings: {
        team: 'Alpha', bowlingTeam: 'Beta', totalRuns: payload, totalWickets: 5,
        totalBalls: 120, oversString: payload, strikerIdx: 0, nonStrikerIdx: 1,
        players: [{ name: 'P1', runs: payload, balls: 30, fours: 4, sixes: 1, isDismissed: true, dismissalType: 'Caught', fielderName: payload }],
        bowlers: [{ name: 'B1', ballsBowled: 24, runs: payload, wickets: 2 }],
      },
      secondInnings: undefined,
      advancedSettings: {},
      createdAt: '2026-12-16T00:00:00.000Z',
    };
    const html = ScorecardHtmlGenerator.generateHtml(match);
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toMatch(/>NaN<|NaN overs|RR NaN/);
  });

  it('puppeteer disables JS and intercepts requests', () => {
    const src = read('src/features/scoring/pdf/puppeteerBrowser.ts');
    expect(src).toContain('setJavaScriptEnabled(false)');
    expect(src).toContain('setRequestInterception(true)');
  });
});

describe('D CSP / error boundaries / gitignore', () => {
  it('both CSP copies allow Sentry ingest', () => {
    for (const f of ['next.config.mjs', 'src/app/layout.tsx']) {
      const src = read(f);
      expect(src).toContain('https://*.ingest.sentry.io');
      expect(src).toContain('https://*.ingest.us.sentry.io');
      expect(src).toContain('https://*.ingest.de.sentry.io');
    }
  });

  it('error boundaries capture + chunk recovery', () => {
    for (const f of ['src/app/error.tsx', 'src/app/global-error.tsx']) {
      const src = read(f);
      expect(src).toContain('reportError');
      expect(src).toContain('attemptChunkRecovery');
    }
  });

  it('.gitignore covers google-services and keystores', () => {
    const src = read('.gitignore');
    expect(src).toContain('google-services.json');
    expect(src).toContain('*.keystore');
    expect(src).toContain('*.jks');
  });
});
