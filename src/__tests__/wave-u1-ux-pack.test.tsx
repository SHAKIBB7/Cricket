// @vitest-environment jsdom
/**
 * Wave U1 (audit fix-all, 2026-12-05) — UX pack part 1:
 *  - #12 scorer invite UI: the panel's invite-link block
 *    (create / copy / regenerate-with-confirm / retryable error)
 *    and the /matches/join/[matchId] landing page states
 *    (signed-out → auto-resume after sign-in, success,
 *    already-scorer, own match, invalid link, unavailable,
 *    missing token).
 *  - #14 rematch: the prefill handoff (build → stash → one-shot
 *    consume; tournament linkage never carried or honoured).
 *  - #18 private-share recipient state: the entry marker helpers
 *    plus source pins for the match-center wiring (the center
 *    client is never mounted by any suite — same approach as
 *    multi-scorer-ui's score-page pins).
 *  - #16: every Wave U1 key exists in BOTH dictionaries with a
 *    non-empty Bengali translation (the exact-parity guard lives
 *    in feature-i18n-pages.test.ts).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import React, { useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { LanguageProvider } from '../context/LanguageContext';
import { TRANSLATIONS } from '../i18n';
import { MatchScorersPanel } from '../components/scoring/MatchScorersPanelBody';
import JoinMatchPage from '../app/matches/join/[matchId]/client';
import {
  buildRematchPrefill,
  consumeRematchPrefill,
  stashRematchPrefill,
  REMATCH_PREFILL_KEY,
  type RematchPrefill,
} from '../features/scoring/rematch/rematchPrefill';
import {
  isShareEntrySearch,
  withShareEntryMarker,
} from '../features/scoring/share/shareLink';
import type { MatchScorecard } from '../domain/cricket/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const OWNER = 'uid-owner-0000000001';
const SCORER = 'uid-scorer-000000001';
const JOINER = 'uid-joiner-0000000005';

// ── Mutable mock state ──────────────────────────────────────
const mocks = vi.hoisted(() => ({
  authUser: null as { uid: string } | null,
  authLoading: false,
  signInResult: { success: true } as { success: boolean; cancelled?: boolean },
  joinResult: null as any,
  joinCalls: [] as Array<{ matchId: string; token: string; uid: string }>,
  ensureResult: null as any,
  rotateResult: null as any,
  localMatch: null as any,
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: mocks.authUser,
    isLoading: mocks.authLoading,
    isConfigured: true,
    signInWithGoogle: vi.fn(async () => {
      if (mocks.signInResult.success) {
        mocks.authUser = { uid: JOINER };
        return { ...mocks.signInResult, user: { uid: JOINER } };
      }
      return mocks.signInResult;
    }),
  }),
}));

vi.mock('../lib/useShellRouteParam', () => ({
  useShellRouteParam: () => 'm1',
}));

vi.mock('../infrastructure/storage/MatchRepository', () => ({
  MatchRepository: {
    getMatch: vi.fn(async () => mocks.localMatch),
  },
}));

vi.mock('../infrastructure/storage/MatchSharingService', () => ({
  MatchSharingService: {
    addScorer: vi.fn(async () => ({ ok: false, reason: 'list-full' })),
    removeScorer: vi.fn(async () => ({ ok: false, reason: 'not-owner' })),
    releaseScoringClaim: vi.fn(async () => ({ ok: false, reason: 'not-owner' })),
    ensureInviteToken: vi.fn(async () => mocks.ensureResult),
    rotateInviteToken: vi.fn(async () => mocks.rotateResult),
    joinMatchViaInvite: vi.fn(async (matchId: string, token: string, uid: string) => {
      mocks.joinCalls.push({ matchId, token, uid });
      return mocks.joinResult;
    }),
  },
}));

function makeMatch(overrides: Partial<MatchScorecard> = {}): MatchScorecard {
  return {
    id: 'm1',
    teamA: 'HUNGRY XI',
    teamB: 'PASASH',
    tossWinner: 'HUNGRY XI',
    tossDecision: 'Batting',
    totalOvers: 20,
    status: 'COMPLETED',
    currentInnings: 2,
    targetScore: 0,
    advancedSettings: {
      players: 11,
      noBall: true,
      noBallReball: true,
      noBallRun: 1,
      wideBall: true,
      wideReball: true,
      wideRun: 1,
      isManualLimitEnabled: false,
      manualOverLimit: 4,
      bowlingLimitMode: 'international',
      maxOversPerBowler: 5,
    },
    venue: 'Central Field',
    groundId: 'g1',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T12:00:00.000Z',
    userId: OWNER,
    ...overrides,
  } as MatchScorecard;
}

// ── Render helpers (mirroring multi-scorer-ui.test.tsx) ────
let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

async function render(node: React.ReactNode) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<LanguageProvider>{node}</LanguageProvider>);
  });
  await flush();
  await flush();
}

async function click(el: Element) {
  await act(async () => {
    (el as HTMLElement).click();
  });
  await flush();
  await flush();
}

function findButton(scope: ParentNode, text: string): HTMLButtonElement {
  const btn = Array.from(scope.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(text),
  );
  if (!btn) throw new Error(`button not found: ${text}`);
  return btn as HTMLButtonElement;
}

function PanelHarness() {
  const [match, setMatch] = useState<MatchScorecard>(() => makeMatch());
  return (
    <MatchScorersPanel
      matchId="m1"
      match={match}
      currentUid={OWNER}
      onSharingChange={setMatch}
    />
  );
}

beforeEach(() => {
  mocks.authUser = null;
  mocks.authLoading = false;
  mocks.signInResult = { success: true };
  mocks.joinResult = { ok: true, match: makeMatch({ scorerUids: [JOINER] }) };
  mocks.joinCalls = [];
  mocks.ensureResult = { ok: true, token: 'tok-aaa' };
  mocks.rotateResult = { ok: true, token: 'tok-bbb' };
  mocks.localMatch = null;
  document.body.innerHTML = '';
  window.history.pushState({}, '', '/matches/join/m1?t=tok-aaa');
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn(async () => {}) },
    configurable: true,
  });
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root.unmount();
    });
  }
  document.body.innerHTML = '';
});

// ── #12: invite panel ───────────────────────────────────────
describe('invite link block (owner panel)', () => {
  it('creates the link via ensureInviteToken and shows the join URL', async () => {
    await render(<PanelHarness />);
    const block = container.querySelector('[data-testid="invite-link-block"]');
    expect(block).toBeTruthy();
    await click(findButton(container, 'Create invite link'));
    const link = container.querySelector('[data-testid="invite-link-text"]');
    expect(link?.textContent).toContain('/matches/join/m1?t=tok-aaa');
  });

  it('copies the link to the clipboard', async () => {
    await render(<PanelHarness />);
    await click(findButton(container, 'Create invite link'));
    await click(findButton(container, 'Copy ID'));
    expect((navigator.clipboard.writeText as any).mock.calls[0][0]).toContain(
      '/matches/join/m1?t=tok-aaa',
    );
  });

  it('regenerates only after the confirmation dialog is confirmed', async () => {
    await render(<PanelHarness />);
    await click(findButton(container, 'Create invite link'));
    await click(findButton(container, 'Regenerate link'));
    // Dialog (portalled to body) explains the old link dies.
    expect(document.body.textContent).toContain('The old link will stop working');
    // The dialog's confirm is the button whose text is EXACTLY
    // 'Regenerate' (the panel trigger reads 'Regenerate link').
    const confirmBtn = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Regenerate',
    );
    expect(confirmBtn).toBeTruthy();
    await click(confirmBtn!);
    const link = container.querySelector('[data-testid="invite-link-text"]');
    expect(link?.textContent).toContain('t=tok-bbb');
  });

  it('shows a retryable error when token creation fails (offline)', async () => {
    mocks.ensureResult = { ok: false, reason: 'unavailable' };
    await render(<PanelHarness />);
    await click(findButton(container, 'Create invite link'));
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Could not create the invite link');
    expect(findButton(container, 'Try again')).toBeTruthy();
    // Retry succeeds once the service recovers.
    mocks.ensureResult = { ok: true, token: 'tok-ccc' };
    await click(findButton(container, 'Try again'));
    expect(
      container.querySelector('[data-testid="invite-link-text"]')?.textContent,
    ).toContain('t=tok-ccc');
  });
});

// ── #12: join page ──────────────────────────────────────────
describe('join page states', () => {
  it('signed out: explains and offers sign-in; the join resumes automatically after sign-in', async () => {
    await render(<JoinMatchPage />);
    expect(container.querySelector('[data-testid="join-needs-signin"]')).toBeTruthy();
    expect(container.textContent).toContain("You've been invited to score");
    await click(findButton(container, 'Sign in with Google'));
    expect(container.querySelector('[data-testid="join-success"]')).toBeTruthy();
    expect(container.textContent).toContain('HUNGRY XI vs PASASH');
    expect(mocks.joinCalls).toEqual([{ matchId: 'm1', token: 'tok-aaa', uid: JOINER }]);
  });

  it('signed in: joins directly and shows the success state', async () => {
    mocks.authUser = { uid: JOINER };
    await render(<JoinMatchPage />);
    expect(container.querySelector('[data-testid="join-success"]')).toBeTruthy();
    expect(container.textContent).toContain("You're a scorer!");
  });

  it('invalid link state for a wrong/rotated token', async () => {
    mocks.authUser = { uid: JOINER };
    mocks.joinResult = { ok: false, reason: 'invalid-link' };
    await render(<JoinMatchPage />);
    expect(container.querySelector('[data-testid="join-invalid"]')).toBeTruthy();
    expect(container.textContent).toContain('Ask the match owner for a fresh link');
  });

  it('unavailable state offers a retry that re-attempts the join', async () => {
    mocks.authUser = { uid: JOINER };
    mocks.joinResult = { ok: false, reason: 'unavailable' };
    await render(<JoinMatchPage />);
    expect(container.querySelector('[data-testid="join-unavailable"]')).toBeTruthy();
    mocks.joinResult = { ok: true, match: makeMatch({ scorerUids: [JOINER] }) };
    await click(findButton(container, 'Try again'));
    expect(container.querySelector('[data-testid="join-success"]')).toBeTruthy();
    expect(mocks.joinCalls.length).toBe(2);
  });

  // Bug Hunt 6 BH6-37: the page no longer classifies from the
  // local record — a stale local copy listing the user used to
  // short-circuit to "Already a scorer" with NO join attempt,
  // stranding a removed-then-reinvited scorer. The service
  // verifies membership against the cloud; the page routes
  // through it even when the local record lists the user.
  it('a stale local record listing the user does NOT short-circuit — the service decides (already)', async () => {
    mocks.authUser = { uid: SCORER };
    mocks.localMatch = makeMatch({ scorerUids: [SCORER] });
    mocks.joinResult = {
      ok: true,
      match: makeMatch({ scorerUids: [SCORER] }),
      alreadyMember: true,
    };
    await render(<JoinMatchPage />);
    expect(mocks.joinCalls.length).toBe(1);
    expect(container.querySelector('[data-testid="join-already"]')).toBeTruthy();
  });

  it('own match comes from the service cloud check, not the local record', async () => {
    mocks.authUser = { uid: OWNER };
    mocks.localMatch = makeMatch();
    mocks.joinResult = { ok: false, reason: 'own-match' };
    await render(<JoinMatchPage />);
    expect(mocks.joinCalls.length).toBe(1);
    expect(container.querySelector('[data-testid="join-own"]')).toBeTruthy();
  });

  it('missing token shows the incomplete-link state and never joins', async () => {
    window.history.pushState({}, '', '/matches/join/m1');
    mocks.authUser = { uid: JOINER };
    await render(<JoinMatchPage />);
    expect(container.querySelector('[data-testid="join-missing"]')).toBeTruthy();
    expect(mocks.joinCalls).toEqual([]);
  });

});

// ── #14: rematch prefill handoff ────────────────────────────
function fakeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    map,
  };
}

describe('rematch prefill', () => {
  it('builds from a scorecard: teams, squads, overs, venue/ground, conditions', () => {
    const squad = [{ name: 'P1' }, { name: 'P2' }] as any;
    const prefill = buildRematchPrefill(
      makeMatch({
        teamASquad: squad,
        advancedSettings: {
          ...makeMatch().advancedSettings,
          teamBSquad: [{ name: 'Q1' }] as any,
        },
      }),
    );
    expect(prefill.teamA).toBe('HUNGRY XI');
    expect(prefill.teamB).toBe('PASASH');
    expect(prefill.teamASquad).toBe(squad);
    expect(prefill.teamBSquad).toEqual([{ name: 'Q1' }]);
    expect(prefill.overs).toBe(20);
    expect(prefill.venue).toBe('Central Field');
    expect(prefill.groundId).toBe('g1');
    expect(prefill.players).toBe(11);
    expect(prefill.bowlingLimitMode).toBe('international');
    expect(prefill.sourceWasTournament).toBe(false);
    expect((prefill as any).tournamentId).toBeUndefined();
    expect((prefill as any).fixtureId).toBeUndefined();
  });

  it('a tournament source is flagged but its linkage is NOT carried', () => {
    const prefill = buildRematchPrefill(
      makeMatch({
        advancedSettings: {
          ...makeMatch().advancedSettings,
          tournamentId: 'tourn-1',
          fixtureId: 'fix-1',
        },
      }),
    );
    expect(prefill.sourceWasTournament).toBe(true);
    const roundTripped = JSON.parse(JSON.stringify(prefill)) as RematchPrefill;
    expect((roundTripped as any).tournamentId).toBeUndefined();
    expect((roundTripped as any).fixtureId).toBeUndefined();
  });

  it('stash → consume round-trips and is one-shot', () => {
    const storage = fakeStorage();
    const prefill = buildRematchPrefill(makeMatch());
    expect(stashRematchPrefill(prefill, storage)).toBe(true);
    expect(storage.map.has(REMATCH_PREFILL_KEY)).toBe(true);
    expect(consumeRematchPrefill(storage)).toEqual(prefill);
    expect(consumeRematchPrefill(storage)).toBeNull();
  });

  it('consume rejects a payload smuggling tournament linkage', () => {
    const storage = fakeStorage();
    storage.setItem(
      REMATCH_PREFILL_KEY,
      JSON.stringify({ teamA: 'A', teamB: 'B', overs: 20, teamASquad: [], teamBSquad: [], tournamentId: 'x' }),
    );
    expect(consumeRematchPrefill(storage)).toBeNull();
  });

  it('consume returns null for malformed or absent payloads', () => {
    const storage = fakeStorage();
    expect(consumeRematchPrefill(storage)).toBeNull();
    storage.setItem(REMATCH_PREFILL_KEY, '{not json');
    expect(consumeRematchPrefill(storage)).toBeNull();
    storage.setItem(REMATCH_PREFILL_KEY, JSON.stringify({ teamA: 'A' }));
    expect(consumeRematchPrefill(storage)).toBeNull();
  });
});

// ── #18: share entry marker + center wiring ─────────────────
describe('private-share recipient state (#18)', () => {
  it('marks only shared URLs and detects the marker', () => {
    expect(withShareEntryMarker('https://app.test/matches/center/m1')).toBe(
      'https://app.test/matches/center/m1?src=share',
    );
    expect(isShareEntrySearch('?src=share')).toBe(true);
    expect(isShareEntrySearch('?src=other')).toBe(false);
    expect(isShareEntrySearch('')).toBe(false);
  });

  it('the match center renders the private state only on the shared-link entry', () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), 'src/app/matches/center/[matchId]/client.tsx'),
      'utf8',
    );
    expect(src).toContain('isShareEntrySearch(window.location.search)');
    expect(src).toContain('data-testid="center-private-share-state"');
    expect(src).toContain("t('share_private_title', 'This match is private')");
    expect(src).toContain("t('share_private_desc'");
    // The generic not-found state stays for non-share entries.
    expect(src).toContain("t('center_not_found', 'Match Not Found')");
  });
});

// ── #16: catalogue coverage for the wave's keys ─────────────
describe('Wave U1 i18n keys', () => {
  it('every wave key exists in EN and BN with non-empty Bengali', () => {
    const prefixes = [
      'share_invite_', 'join_', 'rematch', 'newm_rematch_', 'share_private_',
      'bowling_', 'panel_', 'pdf_', 'badge_', 'chess_', 'loading_',
      'live_chart_', 'modal_', 'nav_', 'ground_', 'opening_back_',
      'score_striker_', 'score_nonstriker_', 'shotzone_', 'anim_',
      'profile_display_', 'profile_discard_',
    ];
    const keys = Object.keys(TRANSLATIONS.en).filter((k) =>
      prefixes.some((p) => k.startsWith(p)),
    );
    expect(keys.length).toBeGreaterThan(100);
    for (const key of keys) {
      expect(TRANSLATIONS.bn[key], `bn missing: ${key}`).toBeTruthy();
      expect(TRANSLATIONS.bn[key].trim().length).toBeGreaterThan(0);
    }
  });
});
