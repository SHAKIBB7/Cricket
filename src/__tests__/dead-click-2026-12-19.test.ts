import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

/**
 * Dead-click audit fixes (TAIMUR, 2026-12-19): every control that
 * looked tappable but did nothing — the scoreboard-hero class —
 * wired to its existing destination or stripped of the false
 * affordance. Static source pins per fix group, following the
 * scoreboard-hero-click.test.ts pattern.
 */
const read = (rel: string) =>
  fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

const score = read('app/matches/score/[matchId]/client.tsx');
const live = read('app/live/[matchId]/client.tsx');
const summary = read('app/matches/summary/[matchId]/client.tsx');
const home = read('app/page.tsx');
const centre = read('app/live/tournament/[key]/client.tsx');
const tournament = read('app/tournaments/[id]/client.tsx');
const profile = read('app/profile/page.tsx');
const navigation = read('components/layout/Navigation.tsx');
const tools = read('components/navigation/ToolsAndAccountsPanel.tsx');

describe('Scoring / live / summary dead clicks', () => {
  it('umpire view has inbound links (live Info + Match Info)', () => {
    expect(live).toContain('href={`/live/${doc.matchId}/umpire`}');
    expect(score).toContain('href={`/live/${matchId}/umpire`}');
  });

  it('crease placeholder rows open selectors, mobile + desktop', () => {
    const bat = read('components/scoring/ActiveBatsmenTable.tsx');
    const bowl = read('components/scoring/ActiveBowlerTable.tsx');
    expect(bat).toContain('onOpenBatterSelector?.(isStriker)');
    expect(bowl).toContain('onOpenBowlerSelector?.()');
    // passed in BOTH trees (mobile was missing)
    expect(score.match(/onOpenBatterSelector=\{handleOpenBatterSelector\}/g)).toHaveLength(2);
    expect(score.match(/onOpenBowlerSelector=\{openBowlerSelector\}/g)).toHaveLength(2);
  });

  it('penalty chips are non-interactive dashed in the local OverBallButton', () => {
    expect(score).toContain('isPenaltyLogEntry(ball)');
    expect(score).toContain('border-dashed border-amber-500/70');
    expect(score).toContain('over-penalty-${idx}');
  });

  it('scoring-locked disables Retire/Penalty/Swap everywhere', () => {
    // mobile retire+penalty, desktop strip swap, desktop retire+penalty
    // (keypad/undo/swap quick actions already carried it)
    expect(score.match(/disabled=\{scoringLocked\}/g)!.length).toBeGreaterThanOrEqual(9);
  });

  it('yet-to-bat pill is muted dashed; win% glyph dropped', () => {
    expect(live).toContain('border-dashed border-slate-300');
    expect(live).not.toContain('ⓘ');
  });

  it('OutModal free-hit disabled buttons are visibly disabled', () => {
    const out = read('components/modals/OutModal.tsx');
    expect(out.match(/disabled:opacity-40/g)).toHaveLength(2);
  });

  it('silent clipboard/DLS failures surface', () => {
    expect(summary).toContain("showAppToast('Could not copy report'");
    expect(live).toContain('linkCopyFailed');
    const scorers = read('components/scoring/MatchScorersPanelBody.tsx');
    expect(scorers).toContain('await navigator.clipboard.writeText(uid)');
    expect(scorers).toContain('await navigator.clipboard.writeText(inviteLink)');
    expect(score).toContain('dls_conclude_failed');
    const dls = read('components/modals/DlsModal.tsx');
    const conclude = dls.slice(dls.indexOf('onConcludeDls();') - 400, dls.indexOf('onConcludeDls();') + 40);
    expect(conclude).not.toContain('onClose();');
  });

  it('hover-only rows wired or de-hovered', () => {
    const panel = read('components/scoring/MatchesPanel.tsx');
    expect(panel).toContain('router.push(`/matches/center/${m.id}`)');
    expect(panel).toContain('cursor-pointer');
    expect(read('components/modals/BatsmanProfileModal.tsx')).not.toContain(
      'hover:bg-slate-800/50 py-2.5'
    );
    expect(read('components/scoring/AdvancedAnalyticsPanel.tsx')).not.toContain(
      'hover:bg-muted/30'
    );
  });

  it('summary MoM card opens the profile; reason expands', () => {
    expect(summary).toContain('onClick={openMomProfile}');
    expect(summary).toContain('momReasonExpanded');
    expect(summary).toContain('aria-expanded={momReasonExpanded}');
  });

  it('keyboard: heroes, crease, performers, scoreboard rows', () => {
    expect(score.match(/data-testid="scoreboard-hero-(mobile|desktop)"/g)).toHaveLength(2);
    expect(score).toContain("toggleView('scoreboard')");
    for (const rel of [
      'components/scoring/ActiveBatsmenTable.tsx',
      'components/scoring/ActiveBowlerTable.tsx',
      'components/scoring/IntegratedScoreboard.tsx',
      'app/grounds/page.tsx',
      'components/modals/GroundSelectorModal.tsx',
    ]) {
      const src = read(rel);
      expect(src, rel).toContain('tabIndex={0}');
      expect(src, rel).toContain("e.key === 'Enter'");
    }
    expect(summary).toContain('setSelectedBatsman(topScorer.player)');
  });
});

describe('Home / matches / teams / tournaments / players', () => {
  it('public centre leaders plain without squad; fixture cards link', () => {
    expect(centre).toContain('hasSquadPlayer');
    expect(centre).toContain("const RowTag = openable ? 'button' : 'div'");
    expect(centre).toContain('href={`/live/${fixture.matchId}`}');
  });

  it('owner fixtures: View Match + Resume, playoff too', () => {
    expect(tournament).toContain('href={`/matches/center/${fixture.matchId}`}');
    expect(tournament).toContain('href={`/matches/score/${fixture.matchId}`}');
    expect(tournament).toContain('href={`/matches/center/${fix.matchId}`}');
    expect(tournament).toContain('href={`/matches/score/${fix.matchId}`}');
  });

  it('home tiles link; banner whole-tap resumes; All Matches exempt', () => {
    expect(home).toContain('<Link href="/matches/history"');
    expect(home).toContain('<Link href="/teams"');
    expect(home).toContain('<Link href="/tournaments"');
    expect(home).toContain('router.push(`/matches/score/${ongoingMatch.id}`)');
    expect(home).toContain('onClick={(e) => e.stopPropagation()}');
  });

  it('leaderboards link to profiles; standings de-hovered', () => {
    expect(tournament.match(/playerProfileHref\(/g)).toHaveLength(3);
    expect(tournament).not.toContain('py-3 hover:bg-muted/40');
  });

  it('/players has entry points (Tools panel + home)', () => {
    expect(tools).toContain('href="/players"');
    expect(home).toContain('href="/players"');
  });

  it('public-page toggle blocked signed-out; View hidden until published', () => {
    expect(tournament).toContain('if (next && !user?.uid)');
    expect(tournament).toContain('{tournament.publicPage && user?.uid && (');
  });

  it('discovery recency strip inside the card link', () => {
    const list = read('components/live/PublicTournamentsList.tsx');
    const linkEnd = list.indexOf('</Link>');
    expect(list.indexOf('recencyText(snapshot.updatedAtMs')).toBeLessThan(linkEnd);
  });

  it('new-match toggle rows are labels; quick-pick fills Away; picker disables opponent', () => {
    const nm = read('app/matches/new/page.tsx');
    expect(nm.match(/<label className="flex items-center justify-between gap-2 cursor-pointer">/g)).toHaveLength(3);
    expect(nm).toContain('if (!homeTeam) setHomeTeam(t.name);');
    expect(nm).toContain('else setAwayTeam(t.name);');
    expect(nm).toContain('disabled={isOpponent}');
    expect(nm).toContain('aria-pressed={selected}');
  });

  it('teams captain/manager profile links; empty slot opens editor', () => {
    const teams = read('app/teams/page.tsx');
    expect(teams).toContain('captainRecord');
    expect(teams).toContain('managerRecord');
    expect(teams).toContain('onClick={() => handleOpenEditor(team)}');
  });

  it('schedule cards whole-tap; history empty CTA + venue filter', () => {
    expect(tournament.match(/router\.push\(`\/matches\/center\/\$\{fixture\.matchId\}`\)/g)!.length).toBeGreaterThanOrEqual(4);
    const history = read('app/matches/history/page.tsx');
    expect(history).toContain('history_clear_filters');
    expect(history).toContain("router.push('/matches/new')");
    expect(history).toContain('setFilterGroundId(m.groundId)');
  });
});

describe('Profile / nav / modals', () => {
  it('theme sync both directions', () => {
    expect(navigation).toContain("window.addEventListener('theme-change', onThemeChange)");
    expect(navigation).toContain("window.dispatchEvent(new Event('theme-change'))");
    expect(profile).toContain("window.addEventListener('theme-change', onThemeChange)");
  });

  it('guest forgot password; sync anchor; copy/retry surfaced', () => {
    expect(profile).toContain("t('forgot_password', 'Forgot password?')");
    expect(profile).toContain('id="sync"');
    expect(profile).toContain('scroll-mt-24');
    expect(profile).toContain('await navigator.clipboard.writeText(user.uid)');
    expect(profile).toContain('await navigator.clipboard.writeText(diag)');
    expect(profile).toContain('profile_retry_failed');
    const row = read('components/profile/ScorerIdRow.tsx');
    expect(row).toContain('await navigator.clipboard.writeText(uid)');
  });

  it('sheet handle tap cycles detent; appearance chevron gone', () => {
    const sheet = read('components/overlay/UnifiedSheet.tsx');
    expect(sheet).toContain('cycleDetentOnTap');
    expect(tools).not.toContain('ChevronDown');
  });

  it('rename pencil guarded by handler presence', () => {
    expect(read('components/modals/BatsmanProfileModal.tsx')).toContain(
      'const canEditName = !!(isStriker || isNonStriker) && !!onRenamePlayer;'
    );
    expect(read('components/modals/BowlerProfileModal.tsx')).toContain(
      'const canEditName = !!isCurrentlyBowling && !!onRenamePlayer;'
    );
  });
});
