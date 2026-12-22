import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * Tournament toss step (2026-12-22, TAIMUR's bug report):
 * fixture Score Match launched straight into opening players with
 * tossWinner=homeTeam / tossDecision='Batting' hardcoded — no toss
 * choice, home team always batted first. Pins: the toss step exists,
 * the chosen winner/decision flow into pending_match_setup, and the
 * Resume path (existing match) never re-asks the toss.
 */
const root = process.cwd();
const client = readFileSync(
  join(root, 'src/app/tournaments/[id]/client.tsx'),
  'utf8'
);
const en = readFileSync(join(root, 'src/i18n/en.ts'), 'utf8');
const bn = readFileSync(join(root, 'src/i18n/bn.ts'), 'utf8');

describe('tournament toss step', () => {
  it('Score Match opens the toss step instead of launching directly', () => {
    expect(client).toContain('data-testid="tournament-toss-step"');
    expect(client).toContain('setTossFixture(fixture)');
    expect(client).not.toContain('onClick={() => handleLaunchMatch(fixture)}');
  });

  it('toss is no longer hardcoded to home team batting', () => {
    expect(client).not.toContain("tossWinner: fixture.homeTeam,\n tossDecision: 'Batting'");
    expect(client).toContain(
      "tossWinner: winnerSide === 'home' ? fixture.homeTeam : fixture.awayTeam || ''"
    );
    expect(client).toContain('tossDecision: decision');
  });

  it('asks who won and bat/bowl, shows who bats first, EN+BN', () => {
    expect(client).toContain("t('newm_who_won_toss'");
    expect(client).toContain("t('newm_toss_decision'");
    expect(client).toContain("t('newm_elected_bat'");
    expect(client).toContain("t('newm_elected_bowl'");
    expect(client).toContain("t('tourney_toss_bats_first'");
    expect(en).toContain("tourney_toss_bats_first: '{team} will bat first'");
    expect(bn).toContain("tourney_toss_bats_first: '{team} আগে ব্যাটিং করবে'");
  });

  it('confirm launches with the chosen toss; cancel launches nothing', () => {
    expect(client).toContain(
      'handleLaunchMatch(fixture, tossWinnerSide, tossDecision)'
    );
    expect(client).toContain('onClose={() => setTossFixture(null)}');
  });

  it('resume path goes straight to scoring — no re-toss', () => {
    expect(client).toContain('href={`/matches/score/${fixture.matchId}`}');
    const resumeIdx = client.indexOf("t('panel_resume_scoring'");
    const tossIdx = client.indexOf('data-testid="tournament-toss-step"');
    expect(resumeIdx).toBeGreaterThan(-1);
    expect(tossIdx).toBeGreaterThan(resumeIdx);
  });
});
