/**
 * Offline Phase 3 (2026-12-21) regression pins.
 * Gaps: PDF lazy chunks were excluded from offline warming (first
 * offline PDF failed), the server export was attempted even when
 * offline / on Cloudflare Pages, the resolved ground name was
 * dropped on the client path, and neither PDF carried the over
 * timeline.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { ScorecardPdfGenerator } from '@/features/scoring/pdf/ScorecardPdfGenerator';
import { ScorecardHtmlGenerator } from '@/features/scoring/pdf/ScorecardHtmlGenerator';
import type { MatchScorecard } from '@/domain/cricket/types';

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

function innings(team: string, bowlingTeam: string, bowler: string): any {
  return {
    inningsNumber: 1, team, bowlingTeam, totalRuns: 25, totalWickets: 1,
    totalBalls: 12, oversString: '2.0', wideRuns: 1, nbRuns: 0, byeRuns: 0,
    lbRuns: 0, penaltyRuns: 0, penaltyRunsAgainst: 0, strikerIdx: 0,
    nonStrikerIdx: 1, currentBowlerIdx: 0, nextPlayerIdx: 2,
    lastCompletedOverBowlerIdx: 0, isOverComplete: true, isFreeHit: false,
    thisOverLog: ['1', 'W', '4', '0', '2', '1'], fallOfWickets: [],
    pastPartnerships: [], currentPartnership: { batter1: 'A', batter2: 'B', runs: 10, balls: 6 },
    players: [
      { id: 'p1', name: 'আলামিন হোসেন', runs: 15, balls: 8, fours: 2, sixes: 0, dotBalls: 1, ballLog: [], bowlersFaced: {}, runsVsBowler: {}, isDismissed: true, dismissalText: 'বোল্ড' },
      { id: 'p2', name: 'Riyad', runs: 10, balls: 6, fours: 1, sixes: 0, dotBalls: 1, ballLog: [], bowlersFaced: {}, runsVsBowler: {}, isDismissed: false },
    ],
    bowlers: [{
      id: 'b1', name: bowler, ballsBowled: 12, maidens: 0, runs: 25, wickets: 1,
      overHistory: [
        { overNumber: 1, log: ['4', '1', 'Wd', '6', '0', '2', '1'] },
        { overNumber: 2, log: ['1', 'W', '4', '0', '2', '1'] },
      ],
    }],
  };
}

const match = {
  id: 'm-phase3', teamA: 'হাংরি একাদশ', teamB: 'PASASH', totalOvers: 2,
  status: 'COMPLETED', currentInnings: 2, venue: 'নরসিংদী জেলা স্টেডিয়াম',
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  winner: 'হাংরি একাদশ', result: 'হাংরি একাদশ won by 5 runs', margin: 5, marginType: 'RUNS',
  advancedSettings: { wideRun: 1, noBallRun: 1 },
  firstInnings: innings('হাংরি একাদশ', 'PASASH', 'আলামিন'),
  secondInnings: innings('PASASH', 'হাংরি একাদশ', 'Rahim'),
} as unknown as MatchScorecard;

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('Offline Phase 3: client PDF', () => {
  it('generates a real client PDF with both innings + timeline data', async () => {
    const doc: any = await ScorecardPdfGenerator.generatePdf(match, { groundName: 'নরসিংদী জেলা স্টেডিয়াম' });
    const blob = doc.output('blob');
    expect(blob.size).toBeGreaterThan(10000);
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(1);
  });

  it('HTML (server/print) carries the over timeline for both innings', () => {
    const html = ScorecardHtmlGenerator.generateHtml(match, 'Ground');
    expect(html).toContain('OVER TIMELINE');
    expect(html).toContain('Ov 1');
    expect(html).toContain('Ov 2');
    expect(html).toContain('= 15'); // 4+1+wd+6+0+2+1
    expect(html).toContain('1W');
  });

  it('skips the server attempt when offline and passes groundName to client', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('window', { location: { hostname: 'cricket-theta-snowy.vercel.app' }, requestAnimationFrame: (cb: any) => cb() });
    vi.stubGlobal('document', {});
    vi.stubGlobal('navigator', { onLine: false });
    const genSpy = vi.spyOn(ScorecardPdfGenerator, 'generatePdf')
      .mockResolvedValue({ output: () => new Blob(['%PDF-x']) } as any);
    const { blob } = await ScorecardPdfGenerator.generatePdfDocument(match);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(genSpy).toHaveBeenCalledWith(match, expect.objectContaining({
      groundName: 'নরসিংদী জেলা স্টেডিয়াম', superOverMatch: null,
    }));
    expect(blob).toBeTruthy();
  });

  it('skips the server attempt on Cloudflare Pages hosts', () => {
    vi.stubGlobal('window', { location: { hostname: 'cricprobd.pages.dev' } });
    vi.stubGlobal('navigator', { onLine: true });
    expect(ScorecardPdfGenerator.shouldAttemptServerPdf()).toBe(false);
    vi.stubGlobal('window', { location: { hostname: 'cricket-theta-snowy.vercel.app' } });
    expect(ScorecardPdfGenerator.shouldAttemptServerPdf()).toBe(true);
  });

  it('offline setup warms the PDF stack and persists loaded chunks', () => {
    const setup = read('src/infrastructure/offline/OfflineSetupService.ts');
    expect(setup).toContain('warmOfflinePdfStack');
    expect(setup).toContain('cacheLoadedStaticAssets');
    const manager = read('src/infrastructure/pwa/ServiceWorkerManager.ts');
    expect(manager).toContain('cacheLoadedStaticAssets');
    expect(manager).toContain('isMeteredOrSlowConnection');
    const gen = read('src/features/scoring/pdf/ScorecardPdfGenerator.ts');
    // Lazy: jsPDF stays a dynamic import, never static (bundle budget).
    expect(gen).not.toMatch(/^import (?!type).* from 'jspdf';/m);
    expect(gen).toContain("await import('jspdf')");
  });
});
