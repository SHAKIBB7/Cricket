/**
 * @vitest-environment jsdom
 *
 * Phase 3.3 — the tournament page's Leaderboards tab renders the
 * MVP / Player-of-the-Tournament section above the cap tables:
 * the two-time MoM winner leads, and with no awards recorded the
 * section shows its dashed empty state instead of a table.
 * Harness follows audit-fix-ui.test.tsx (mocked repositories,
 * real client page).
 */
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';

// Tournament Centre Phase 1: the detail page reads the signed-in
// uid for publishing; render tests run signed-out.
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: null }),
}));
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const hoisted = vi.hoisted(() => ({
 tournament: null as Record<string, unknown> | null,
 matches: [] as Record<string, unknown>[],
 params: { id: 't-1' } as Record<string, string>,
}));

vi.mock('next/navigation', () => ({
 useParams: () => hoisted.params,
 useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
 usePathname: () => '/tournaments/t-1',
}));

vi.mock('@/components/navigation', () => ({
 BackButton: () => null,
}));

vi.mock('@/infrastructure/storage/MatchRepository', () => ({
 MatchRepository: {
 getMatch: async () => null,
 getAllMatches: async () => hoisted.matches,
 },
}));

vi.mock('@/infrastructure/storage/FeatureHubRepository', () => ({
 FeatureHubRepository: {
 getTournament: async () => hoisted.tournament,
 saveTournament: async () => undefined,
 },
}));

import TournamentDetailPage from '@/app/tournaments/[id]/page';

function makeTournament() {
 return {
 id: 't-1',
 name: 'MVP Cup',
 format: 'league',
 teams: ['Alpha', 'Bravo'],
 fixtures: [],
 leagueMeetings: 1,
 matchOvers: 20,
 createdAt: '2026-11-01T10:00:00.000Z',
 };
}

function momStats(partial: Record<string, unknown>) {
 return {
 runs: 0,
 balls: 0,
 fours: 0,
 sixes: 0,
 wickets: 0,
 bowlingRuns: 0,
 ballsBowled: 0,
 points: 0,
 ...partial,
 };
}

function completedMatch(id: string, day: string, mom?: string, stats?: Record<string, unknown>) {
 return {
 id,
 teamA: 'Alpha',
 teamB: 'Bravo',
 tossWinner: 'Alpha',
 tossDecision: 'BAT',
 totalOvers: 20,
 status: 'COMPLETED',
 currentInnings: 2,
 targetScore: 0,
 advancedSettings: { tournamentId: 't-1' },
 createdAt: `2026-11-${day}T10:00:00.000Z`,
 updatedAt: `2026-11-${day}T12:00:00.000Z`,
 ...(mom ? { mom } : {}),
 ...(stats ? { momStats: stats } : {}),
 };
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function renderPage(): Promise<void> {
 container = document.createElement('div');
 document.body.appendChild(container);
 root = createRoot(container);
 await act(async () => {
 root?.render(<TournamentDetailPage />);
 });
 // Let the page's async load effects resolve and re-render.
 await act(async () => {
 await new Promise((resolve) => setTimeout(resolve, 20));
 });
 await act(async () => {
 await new Promise((resolve) => setTimeout(resolve, 20));
 });
}

async function openLeadersTab(): Promise<string> {
 const button = Array.from(container?.querySelectorAll('button') ?? []).find((b) =>
 (b.textContent ?? '').includes('Leaderboards')
 );
 expect(button).toBeDefined();
 await act(async () => {
 button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
 });
 return container?.innerHTML ?? '';
}

afterEach(async () => {
 if (root) {
 await act(async () => {
 root?.unmount();
 });
 }
 root = null;
 container?.remove();
 container = null;
 document.body.innerHTML = '';
 hoisted.tournament = null;
 hoisted.matches = [];
});

describe('Phase 3.3 — MVP section on the tournament Leaderboards tab', () => {
 it('renders the MVP table with the two-time winner on top', async () => {
 hoisted.tournament = makeTournament();
 hoisted.matches = [
 completedMatch('m-1', '10', 'Rahim', momStats({ playerId: 'pl_rahim', name: 'Rahim', team: 'Alpha', runs: 54, wickets: 1, finalScore: 62 })),
 completedMatch('m-2', '11', 'Karim', momStats({ playerId: 'pl_karim', name: 'Karim', team: 'Bravo', runs: 71, wickets: 0, finalScore: 70 })),
 completedMatch('m-3', '12', 'Rahim', momStats({ playerId: 'pl_rahim', name: 'Rahim', team: 'Alpha', runs: 33, wickets: 3, finalScore: 74 })),
 ];

 await renderPage();
 const html = await openLeadersTab();

 expect(html).toContain('MVP — Player of the Tournament');
 expect(html).toContain('Rahim');
 expect(html).toContain('Karim');
 // Rahim (2 awards) is listed ahead of Karim (1 award).
 expect(html.indexOf('Rahim')).toBeLessThan(html.indexOf('Karim'));
 // The cap tables still render below the MVP section.
 expect(html).toContain('Orange Cap — Most Runs');
 expect(html).toContain('Purple Cap — Most Wickets');
 });

 it('shows the dashed empty state when no match has a MoM yet', async () => {
 hoisted.tournament = makeTournament();
 hoisted.matches = [completedMatch('m-1', '10')];

 await renderPage();
 const html = await openLeadersTab();

 expect(html).toContain('MVP — Player of the Tournament');
 expect(html).toContain('No Man of the Match awards yet');
 expect(html).toContain('border-dashed');
 });
});
