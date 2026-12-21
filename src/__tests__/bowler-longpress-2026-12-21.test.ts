/**
 * Bowler long-press menu (TAIMUR, 2026-12-21): Change Bowler
 * before any ball (wrong selection, clean swap) and Bowler
 * Retired Hurt mid-over (replacement completes the over).
 * Plus Cloudflare Pages _redirects SPA fallback pin.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { EventSourcedMatchEngine } from '../domain/cricket/match-engine/EventSourcedMatchEngine';
import { bowlerRetiredHurtCommentary } from '../domain/live/commentary';
import { buildOverTimeline } from '@/components/scoring/overTimeline';

function makeMatch() {
  return new EventSourcedMatchEngine({
    teamA: 'Tigers',
    teamB: 'Lions',
    tossWinner: 'Tigers',
    tossDecision: 'Batting',
    totalOvers: 5,
    strikerName: 'Tamim',
    nonStrikerName: 'Litton',
    bowlerName: 'Shaheen',
  });
}

describe('bowler long-press: change before any ball', () => {
  it('clean swap removes the pristine wrong bowler record', () => {
    const e = makeMatch();
    const res = e.changeBowler('Haris', undefined, { reason: 'change' });
    expect(res.success).toBe(true);
    const inn = e.currentInnings;
    expect(inn.bowlers.map((b) => b.name)).toEqual(['Haris']);
    expect(inn.bowlers[inn.currentBowlerIdx].name).toBe('Haris');
  });

  it('change after balls keeps both records (stats preserved)', () => {
    const e = makeMatch();
    e.scoreBall({ runsScored: 4 });
    e.scoreBall({ runsScored: 1 });
    const res = e.changeBowler('Haris', undefined, { reason: 'change' });
    expect(res.success).toBe(true);
    const inn = e.currentInnings;
    expect(inn.bowlers.map((b) => b.name)).toContain('Shaheen');
    expect(inn.bowlers.find((b) => b.name === 'Shaheen')?.runs).toBe(5);
  });
});

describe('bowler long-press: retired hurt mid-over', () => {
  it('flags injured bowler, replacement completes over, split attribution', () => {
    const e = makeMatch();
    e.scoreBall({ runsScored: 4 });
    e.scoreBall({ runsScored: 1 });
    e.scoreBall({ runsScored: 0 });
    const res = e.changeBowler('Haris', undefined, { reason: 'retired-hurt' });
    expect(res.success).toBe(true);
    const inn = e.currentInnings;
    const shaheen = inn.bowlers.find((b) => b.name === 'Shaheen');
    expect(shaheen?.retiredHurt).toBe(true);
    expect(shaheen?.ballsBowled).toBe(3);
    expect(shaheen?.runs).toBe(5);
    // Replacement finishes the over.
    e.scoreBall({ runsScored: 2 });
    e.scoreBall({ runsScored: 0 });
    e.scoreBall({ runsScored: 1 });
    const haris = inn.bowlers.find((b) => b.name === 'Haris');
    expect(haris?.ballsBowled).toBe(3);
    expect(haris?.runs).toBe(3);
    expect(inn.isOverComplete).toBe(true);
    // Timeline shows both bowlers for the split over.
    const timeline = buildOverTimeline(inn);
    const names = JSON.stringify(timeline);
    expect(names).toContain('SHA');
    expect(names).toContain('HAR');
  });

  it('consecutive-over rule bars both split bowlers next over', () => {
    const e = makeMatch();
    e.scoreBall({ runsScored: 1 });
    e.changeBowler('Haris', undefined, { reason: 'retired-hurt' });
    for (let i = 0; i < 5; i++) e.scoreBall({ runsScored: 0 });
    expect(e.currentInnings.isOverComplete).toBe(true);
    expect(e.validateBowlerSelection('Haris').allowed).toBe(false);
    expect(e.validateBowlerSelection('Shaheen').allowed).toBe(false);
    expect(e.validateBowlerSelection('Babar').allowed).toBe(true);
  });

  it('injured bowler cannot return to the same over', () => {
    const e = makeMatch();
    e.scoreBall({ runsScored: 1 });
    e.changeBowler('Haris', undefined, { reason: 'retired-hurt' });
    expect(e.validateBowlerSelection('Shaheen').allowed).toBe(false);
  });

  it('commentary EN+BN names injured and replacement', () => {
    const line = bowlerRetiredHurtCommentary('Shaheen', 'Haris');
    expect(line.en).toContain('Shaheen is injured');
    expect(line.en).toContain('Haris to complete the over');
    expect(line.bn).toContain('Shaheen');
    expect(line.bn).toContain('Haris');
    expect(line.bn).toContain('আহত');
  });

  it('event payload carries reason + previous bowler for replay/feed', () => {
    const e = makeMatch();
    e.scoreBall({ runsScored: 1 });
    e.changeBowler('Haris', undefined, { reason: 'retired-hurt' });
    const ev = [...e.events].reverse().find((x) => x.type === 'BOWLER_CHANGED');
    expect(ev?.payload.reason).toBe('retired-hurt');
    expect(ev?.payload.previousBowlerName).toBe('Shaheen');
  });
});

describe('cloudflare pages deep-route fallback', () => {
  it('public/_redirects rewrites every dynamic route to its placeholder', () => {
    const text = readFileSync(join(process.cwd(), 'public/_redirects'), 'utf8');
    for (const rule of [
      '/live/tournaments/  /live/tournaments/index.html  200',
      '/live/tournament/:key  /live/tournament/_/  200',
      '/live/:matchId/umpire  /live/_/umpire/  200',
      '/live/:matchId  /live/_/  200',
      '/matches/score/:matchId  /matches/score/_/  200',
      '/matches/center/:matchId  /matches/center/_/  200',
      '/matches/summary/:matchId  /matches/summary/_/  200',
      '/matches/join/:matchId  /matches/join/_/  200',
      '/players/:playerKey  /players/_/  200',
      '/tournaments/:id  /tournaments/_/  200',
    ]) {
      expect(text).toContain(rule);
    }
    // No splats: a /* splat matches the empty segment and static
    // siblings, swallowing /tournaments/ (list) and
    // /live/tournaments/ (discovery) into the detail shell.
    const rules = text.split('\n').filter((l) => l.startsWith('/'));
    for (const rule of rules) expect(rule).not.toContain('/*');
    // Static/specific before generic.
    expect(rules.findIndex((l) => l.startsWith('/live/tournaments/'))).toBeLessThan(rules.findIndex((l) => l.startsWith('/live/:matchId  ')));
    expect(rules.findIndex((l) => l.startsWith('/live/tournament/:key'))).toBeLessThan(rules.findIndex((l) => l.startsWith('/live/:matchId  ')));
  });
});
