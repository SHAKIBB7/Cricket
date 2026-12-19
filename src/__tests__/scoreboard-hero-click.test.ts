import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

/**
 * Scoreboard hero click (TAIMUR, 2026-12-19): tapping the main
 * scoreboard banner on the scoring screen must open the full
 * batsmen list (the IntegratedScoreboard view). Probe on v2.3.76
 * with a seeded match at 393x852: hero tap did nothing (keypad
 * stayed, no batting list) while the header SCOREBOARD button
 * opened the full list — the hero simply had no click handler.
 * These pins keep both hero trees (mobile + desktop) wired to
 * the scoreboard view, with inner controls (palette/theme
 * picker, keyboard legend) exempt so they keep their own job.
 */
const client = fs.readFileSync(
  path.resolve(__dirname, '../app/matches/score/[matchId]/client.tsx'),
  'utf8'
);
const navigation = fs.readFileSync(
  path.resolve(__dirname, '../components/layout/Navigation.tsx'),
  'utf8'
);

describe('Scoreboard hero click opens full batsmen list', () => {
  it('wires BOTH hero banners (mobile + desktop) to the open handler', () => {
    expect(client).toContain('data-testid="scoreboard-hero-mobile"');
    expect(client).toContain('data-testid="scoreboard-hero-desktop"');
    const wirings = client.match(/onClick=\{handleOpenScoreboard\}/g) || [];
    expect(wirings.length).toBe(2);
  });

  it('handler opens the scoreboard view (full batsmen list)', () => {
    const start = client.indexOf('const handleOpenScoreboard');
    expect(start).toBeGreaterThan(-1);
    const body = client.slice(start, start + 700);
    expect(body).toContain("toggleView('scoreboard')");
  });

  it('handler exempts inner controls so palette/theme/keyboard keep working', () => {
    const start = client.indexOf('const handleOpenScoreboard');
    const body = client.slice(start, start + 700);
    // Clicks originating on a button / dropdown option / link /
    // input inside the hero must not also open the scoreboard.
    expect(body).toMatch(/closest\(/);
    expect(body).toContain('button');
    expect(body).toContain('return');
  });

  it('heroes advertise the tap (cursor-pointer) with no layout change', () => {
    for (const id of ['scoreboard-hero-mobile', 'scoreboard-hero-desktop']) {
      const at = client.indexOf(`data-testid="${id}"`);
      expect(at).toBeGreaterThan(-1);
      // className sits in the same opening tag, just before testid.
      const tag = client.slice(Math.max(0, at - 600), at);
      expect(tag).toContain('cursor-pointer');
    }
  });

  it('header SCOREBOARD button and scoreboard view stay intact', () => {
    expect(navigation).toContain("onClick={() => toggleView('scoreboard')}");
    expect(client).toContain("activeView === 'scoreboard'");
    expect(client).toContain('<IntegratedScoreboard');
  });
});
