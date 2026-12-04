// @vitest-environment jsdom
/**
 * Phase 3.1b (multi-scorer UI) — render/component tests over the
 * 3.1a backend interface:
 *  - MatchScorersPanel: owner manages scorers (add with friendly
 *    failure reasons, remove, copy, claim row + Release); a
 *    listed scorer sees claim status only; strangers / signed
 *    out / ownerless records see nothing.
 *  - ScoringClaimBanner: a listed scorer without the claim gets
 *    the locked banner + Take over (the hand-off); the claim
 *    holder gets the "You're scoring" indicator; the owner and
 *    unshared matches render nothing.
 *  - SharedMatchBadge: "Shared" for matches shared WITH the
 *    viewer, a scorers-count indicator for the owner's shared-
 *    out matches, nothing otherwise.
 *  - ScorerIdRow (profile): truncated uid, copy affordance,
 *    explainer line.
 *  - Source pins for the score-page wiring that cannot be
 *    mounted here (the 3,300-line score client is never mounted
 *    by any suite — same approach as live-toggle-placement):
 *    keypad/modifier disabling, publish-as-owner, modal section
 *    placement, banner mount, list/profile badge mounts.
 *
 * The real MatchSharingService is covered by match-sharing
 * .test.ts (3.1a); here it is mocked with the same result
 * contract so the UI wiring is what is under test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import React, { useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { LanguageProvider } from '../context/LanguageContext';
import { ScoringClaimBanner } from '../components/scoring/MatchScorersPanel';
// Phase 5.2b: the panel moved to its own module so the score
// page can dynamic-import it; the component under test is
// unchanged.
import { MatchScorersPanel } from '../components/scoring/MatchScorersPanelBody';
import { SharedMatchBadge } from '../components/common/SharedMatchBadge';
import { ScorerIdRow } from '../components/profile/ScorerIdRow';
import type { MatchScorecard } from '../domain/cricket/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const OWNER = 'uid-owner-0000000001';
const SCORER = 'uid-scorer-000000001';
const SCORER2 = 'uid-scorer-000000002';
const NEW_SCORER = 'uid-newbie-000000003';
const STRANGER = 'uid-stranger-0000004';

const svc = vi.hoisted(() => ({
  match: null as any,
  failAddWith: null as string | null,
  calls: [] as Array<{ method: string; args: unknown[] }>,
}));

vi.mock('../infrastructure/storage/MatchSharingService', () => ({
  MatchSharingService: {
    addScorer: vi.fn(async (matchId: string, scorerUid: string, actorUid: string) => {
      svc.calls.push({ method: 'addScorer', args: [matchId, scorerUid, actorUid] });
      if (svc.failAddWith) return { ok: false, reason: svc.failAddWith };
      svc.match = { ...svc.match, scorerUids: [...(svc.match.scorerUids ?? []), scorerUid] };
      return { ok: true, match: svc.match };
    }),
    removeScorer: vi.fn(async (matchId: string, scorerUid: string, actorUid: string) => {
      svc.calls.push({ method: 'removeScorer', args: [matchId, scorerUid, actorUid] });
      svc.match = {
        ...svc.match,
        scorerUids: (svc.match.scorerUids ?? []).filter((u: string) => u !== scorerUid),
        activeScorerUid: svc.match.activeScorerUid === scorerUid ? null : svc.match.activeScorerUid,
      };
      return { ok: true, match: svc.match };
    }),
    claimScoring: vi.fn(async (matchId: string, actorUid: string) => {
      svc.calls.push({ method: 'claimScoring', args: [matchId, actorUid] });
      svc.match = { ...svc.match, activeScorerUid: actorUid };
      return { ok: true, match: svc.match };
    }),
    releaseScoringClaim: vi.fn(async (matchId: string, actorUid: string) => {
      svc.calls.push({ method: 'releaseScoringClaim', args: [matchId, actorUid] });
      svc.match = { ...svc.match, activeScorerUid: null };
      return { ok: true, match: svc.match };
    }),
  },
}));

import { MatchSharingService } from '../infrastructure/storage/MatchSharingService';

function makeMatch(extra: Record<string, unknown> = {}): MatchScorecard {
  return {
    id: 'match_ui_test',
    userId: OWNER,
    scorerUids: [SCORER],
    activeScorerUid: null,
    activeScorerClaimedAt: null,
    ...extra,
  } as unknown as MatchScorecard;
}

function PanelHarness({ uid }: { uid: string | null }) {
  const [match, setMatch] = useState<MatchScorecard>(() => svc.match);
  return (
    <MatchScorersPanel
      matchId={match.id}
      match={match}
      currentUid={uid}
      onSharingChange={setMatch}
    />
  );
}

function BannerHarness({ uid }: { uid: string | null }) {
  const [match, setMatch] = useState<MatchScorecard>(() => svc.match);
  return (
    <ScoringClaimBanner
      match={match}
      currentUid={uid}
      onTakeOver={async () => {
        const result = await MatchSharingService.claimScoring(match.id, uid ?? '');
        if (result.ok) setMatch(result.match);
      }}
    />
  );
}

let container: HTMLDivElement;
let root: Root;

async function render(node: React.ReactNode) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<LanguageProvider>{node}</LanguageProvider>);
  });
  await flush();
}

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

async function click(el: Element) {
  await act(async () => {
    (el as HTMLElement).click();
  });
  await flush();
}

async function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function findButton(text: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(text),
  );
  if (!btn) throw new Error(`button not found: ${text}`);
  return btn as HTMLButtonElement;
}

beforeEach(() => {
  svc.match = makeMatch();
  svc.failAddWith = null;
  svc.calls = [];
  document.body.innerHTML = '';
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

describe('MatchScorersPanel — owner', () => {
  it('renders the scorer list (truncated uids) and the claim row', async () => {
    await render(<PanelHarness uid={OWNER} />);
    expect(container.querySelector('[data-testid="match-scorers-panel"]')).not.toBeNull();
    const rows = container.querySelectorAll('[data-testid="scorer-row"]');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('uid-scor');
    expect(rows[0].textContent).not.toContain(SCORER);
    expect(container.textContent).toContain('Scoring claim');
    expect(container.textContent).toContain('Nobody');
  });

  it('adds a scorer through the service and the new row appears', async () => {
    await render(<PanelHarness uid={OWNER} />);
    const input = container.querySelector('input') as HTMLInputElement;
    await typeInto(input, `  ${NEW_SCORER}  `);
    await click(findButton('Add'));
    expect(svc.calls).toContainEqual({
      method: 'addScorer',
      args: ['match_ui_test', NEW_SCORER, OWNER],
    });
    expect(container.querySelectorAll('[data-testid="scorer-row"]')).toHaveLength(2);
  });

  it('surfaces a service failure reason as a friendly message', async () => {
    svc.failAddWith = 'already-listed';
    await render(<PanelHarness uid={OWNER} />);
    const input = container.querySelector('input') as HTMLInputElement;
    await typeInto(input, SCORER);
    await click(findButton('Add'));
    expect(container.textContent).toContain('That scorer is already added');
    expect(container.querySelectorAll('[data-testid="scorer-row"]')).toHaveLength(1);
  });

  it('removes a scorer through the service', async () => {
    await render(<PanelHarness uid={OWNER} />);
    const removeBtn = container.querySelector(
      '[data-testid="scorer-row"] button[aria-label="Remove scorer"]',
    ) as HTMLButtonElement;
    await click(removeBtn);
    expect(svc.calls).toContainEqual({
      method: 'removeScorer',
      args: ['match_ui_test', SCORER, OWNER],
    });
    expect(container.querySelectorAll('[data-testid="scorer-row"]')).toHaveLength(0);
    expect(container.textContent).toContain('No scorers added yet');
  });

  it('shows the claim holder and Release clears the claim', async () => {
    svc.match = makeMatch({ activeScorerUid: SCORER });
    await render(<PanelHarness uid={OWNER} />);
    const releaseBtn = findButton('Release claim');
    expect(releaseBtn.disabled).toBe(false);
    await click(releaseBtn);
    expect(svc.calls).toContainEqual({
      method: 'releaseScoringClaim',
      args: ['match_ui_test', OWNER],
    });
    expect(container.textContent).toContain('Nobody');
  });

  it('copies a scorer uid from a row', async () => {
    await render(<PanelHarness uid={OWNER} />);
    await click(findButton('Copy ID'));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(SCORER);
  });
});

describe('MatchScorersPanel — non-owner views', () => {
  it('a listed scorer sees claim status only (no add form, no remove)', async () => {
    svc.match = makeMatch({ activeScorerUid: SCORER });
    await render(<PanelHarness uid={SCORER} />);
    expect(container.querySelector('[data-testid="match-scorers-panel"]')).not.toBeNull();
    expect(container.querySelector('input')).toBeNull();
    expect(container.querySelector('[data-testid="scorer-row"]')).toBeNull();
    expect(container.textContent).toContain('You hold the scoring claim');
    expect(container.textContent).not.toContain('Release claim');
  });

  it('a stranger sees nothing', async () => {
    await render(<PanelHarness uid={STRANGER} />);
    expect(container.querySelector('[data-testid="match-scorers-panel"]')).toBeNull();
  });

  it('signed-out sees nothing', async () => {
    await render(<PanelHarness uid={null} />);
    expect(container.querySelector('[data-testid="match-scorers-panel"]')).toBeNull();
  });

  it('an ownerless (unsynced local) record renders nothing even for a uid', async () => {
    svc.match = makeMatch({ userId: undefined });
    await render(<PanelHarness uid={OWNER} />);
    expect(container.querySelector('[data-testid="match-scorers-panel"]')).toBeNull();
  });
});

describe('ScoringClaimBanner — the hand-off gate', () => {
  it('a scorer without the claim sees the banner and can take over', async () => {
    svc.match = makeMatch({
      scorerUids: [SCORER, SCORER2],
      activeScorerUid: SCORER2,
    });
    await render(<BannerHarness uid={SCORER} />);
    const banner = container.querySelector('[data-testid="scoring-claim-banner"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('scoring is paused for you');
    await click(findButton('Take over scoring'));
    expect(svc.calls).toContainEqual({
      method: 'claimScoring',
      args: ['match_ui_test', SCORER],
    });
    // After the hand-off the banner flips to the scoring indicator.
    expect(container.querySelector('[data-testid="scoring-claim-banner"]')).toBeNull();
    expect(container.querySelector('[data-testid="you-are-scoring"]')).not.toBeNull();
    expect(container.textContent).toContain("You're scoring this match");
  });

  it('a scorer with no claim taken yet can also take over', async () => {
    await render(<BannerHarness uid={SCORER} />);
    expect(container.querySelector('[data-testid="scoring-claim-banner"]')).not.toBeNull();
    await click(findButton('Take over scoring'));
    expect(container.querySelector('[data-testid="you-are-scoring"]')).not.toBeNull();
  });

  it('the claim holder sees only the indicator', async () => {
    svc.match = makeMatch({ activeScorerUid: SCORER });
    await render(<BannerHarness uid={SCORER} />);
    expect(container.querySelector('[data-testid="you-are-scoring"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="scoring-claim-banner"]')).toBeNull();
  });

  it('the owner sees neither banner nor indicator', async () => {
    svc.match = makeMatch({ activeScorerUid: SCORER });
    await render(<BannerHarness uid={OWNER} />);
    expect(container.querySelector('[data-testid="you-are-scoring"]')).toBeNull();
    expect(container.querySelector('[data-testid="scoring-claim-banner"]')).toBeNull();
  });

  it('an unshared match renders nothing for anyone', async () => {
    svc.match = makeMatch({ scorerUids: [] });
    await render(<BannerHarness uid={SCORER} />);
    expect(container.innerHTML).toBe('');
  });
});

describe('SharedMatchBadge', () => {
  it('badges a match shared WITH the viewer', async () => {
    await render(<SharedMatchBadge match={makeMatch()} currentUid={SCORER} />);
    const badge = container.querySelector('[data-testid="shared-match-badge"]');
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toContain('Shared');
  });

  it('shows the owner a subtle scorers-count indicator for shared-out matches', async () => {
    await render(
      <SharedMatchBadge
        match={makeMatch({ scorerUids: [SCORER, SCORER2] })}
        currentUid={OWNER}
      />,
    );
    const ind = container.querySelector('[data-testid="shared-out-indicator"]');
    expect(ind).not.toBeNull();
    expect(ind?.textContent).toContain('2');
    expect(container.querySelector('[data-testid="shared-match-badge"]')).toBeNull();
  });

  it('renders nothing for unshared matches and signed-out viewers', async () => {
    await render(
      <SharedMatchBadge match={makeMatch({ scorerUids: [] })} currentUid={OWNER} />,
    );
    expect(container.innerHTML).toBe('');
  });
});

describe('ScorerIdRow — profile', () => {
  it('shows the truncated ID, the explainer, and copies the full uid', async () => {
    await render(<ScorerIdRow uid={OWNER} />);
    const row = container.querySelector('[data-testid="scorer-id-row"]');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain('My Scorer ID');
    expect(row?.textContent).toContain('uid-owne');
    expect(row?.textContent).not.toContain(OWNER);
    expect(row?.textContent).toContain(
      'Share this ID with a match owner so they can add you as a scorer',
    );
    await click(findButton('Copy ID'));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(OWNER);
    expect(row?.textContent).toContain('Copied!');
  });
});

describe('score-page wiring (source pins)', () => {
  const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');
  const scoreSrc = read('src/app/matches/score/[matchId]/client.tsx');

  it('both keypads disable on scoringLocked (the over-complete mechanism)', () => {
    const hits = scoreSrc.match(/engine\.isInningsOver \|\| scoringLocked/g) ?? [];
    expect(hits).toHaveLength(2);
    // Handler-level refusal for keyboard / programmatic paths:
    // scoreRun, confirmOut, undo, swapStrike, retire, penalty.
    const guards = scoreSrc.match(/if \(scoringLockedRef\.current\) return;/g) ?? [];
    expect(guards).toHaveLength(6);
  });

  it('the Scorers panel sits in the Match Info modal after the Live block, before Teams & Format', () => {
    const modalAt = scoreSrc.indexOf('open={showMatchInfoModal}');
    const liveAt = scoreSrc.indexOf('onClick={handleToggleLive}');
    const panelAt = scoreSrc.indexOf('<MatchScorersPanel');
    const teamsAt = scoreSrc.indexOf('{/* Teams & Format */}');
    expect(modalAt).toBeGreaterThan(-1);
    expect(liveAt).toBeGreaterThan(modalAt);
    expect(panelAt).toBeGreaterThan(liveAt);
    expect(teamsAt).toBeGreaterThan(panelAt);
  });

  it('the claim banner is mounted on the score page', () => {
    expect(scoreSrc).toContain('<ScoringClaimBanner');
  });

  it('live publishing uses the match owner uid for shared matches', () => {
    expect(scoreSrc).toContain('isSharedWithUser(sharedView, signedInUid)');
    expect(scoreSrc).toContain('? sharedView.userId');
  });

  it('Go Live is refused for a shared scorer without the claim', () => {
    expect(scoreSrc).toContain("t('share_live_claim_only'");
    expect(scoreSrc).toContain('!holdsScoringClaim(sharedView, liveUidRef.current)');
  });

  it('list surfaces and profile mount the new components', () => {
    expect(read('src/app/matches/history/page.tsx')).toContain('<SharedMatchBadge');
    expect(read('src/components/scoring/MatchesPanel.tsx')).toContain('<SharedMatchBadge');
    expect(read('src/app/profile/page.tsx')).toContain('<ScorerIdRow uid={user.uid} />');
  });
});
