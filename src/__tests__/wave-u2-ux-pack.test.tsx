// @vitest-environment jsdom
/**
 * Wave U2 (audit fix-all, 2026-12-05) — UX pack part 2:
 *  - #13 onboarding + help: the Home Quick Start card (renders its
 *    three deep-linked steps, dismisses via the callback) and the
 *    /help page (all seven concept sections render); the Home gate
 *    itself is source-pinned (Home is never mounted by any suite —
 *    same approach as U1's center/score pins).
 *  - #17 touch targets: OverBallButton renders 44px-class targets
 *    (h-11 + w-11 / min-w-11) in static markup; the score-header
 *    theme chip pin lives in the score-client source assertions.
 *  - #19 keyboard scoring: the pure key→action mapper and the
 *    guard predicate are unit-tested directly; the score page's
 *    wiring (shared toggle handler, legend testids) is
 *    source-pinned. Wide live viewer: the two-column lg layout and
 *    the single-definition panel reuse are source-pinned.
 *  - #16 remainder: every Wave U2 key exists in BOTH dictionaries
 *    with a non-empty Bengali translation (exact-parity guard lives
 *    in feature-i18n-pages.test.ts).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LanguageProvider } from '../context/LanguageContext';
import { TRANSLATIONS } from '../i18n';
import { QuickStartCard } from '../components/home/QuickStartCard';
import HelpPage from '../app/help/page';
import { OverBallButton } from '../components/scoring/OverBallButton';
import {
  mapScoringKey,
  shouldHandleScoringKey,
  type ScoringKeyContext,
} from '../features/scoring/keyboardScoring';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: any) =>
    React.createElement('a', { href, ...rest }, children),
}));

vi.mock('../components/navigation', () => ({
  BackButton: () => null,
}));

const readSrc = (rel: string) =>
  fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

describe('Wave U2 #19 — keyboard mapper', () => {
  it('maps run keys to the pad run buttons (0/1/2/3/4/6)', () => {
    for (const [key, runs] of [['0', 0], ['1', 1], ['2', 2], ['3', 3], ['4', 4], ['6', 6]] as const) {
      expect(mapScoringKey(key)).toEqual({ type: 'runs', runs });
    }
  });

  it('leaves 5 unbound (5 runs go through the other-runs flow)', () => {
    expect(mapScoringKey('5')).toBeNull();
  });

  it('maps D to the dot ball (runs 0 — the pad "0 Dot" button)', () => {
    expect(mapScoringKey('d')).toEqual({ type: 'runs', runs: 0 });
    expect(mapScoringKey('D')).toEqual({ type: 'runs', runs: 0 });
  });

  it('maps W/Y/N to the same modifier toggles the pad buttons use', () => {
    expect(mapScoringKey('w')).toEqual({ type: 'toggleExtra', flag: 'wicket' });
    expect(mapScoringKey('W')).toEqual({ type: 'toggleExtra', flag: 'wicket' });
    expect(mapScoringKey('y')).toEqual({ type: 'toggleExtra', flag: 'wide' });
    expect(mapScoringKey('n')).toEqual({ type: 'toggleExtra', flag: 'no_ball' });
  });

  it('maps U and Backspace to undo, S to swap strike', () => {
    expect(mapScoringKey('u')).toEqual({ type: 'undo' });
    expect(mapScoringKey('Backspace')).toEqual({ type: 'undo' });
    expect(mapScoringKey('s')).toEqual({ type: 'swapStrike' });
  });

  it('ignores everything else, including multi-character keys', () => {
    for (const key of ['x', 'Enter', ' ', 'ArrowLeft', 'Escape', 'F1', '55']) {
      expect(mapScoringKey(key)).toBeNull();
    }
  });
});

describe('Wave U2 #19 — keyboard guard', () => {
  const base: ScoringKeyContext = {
    targetTagName: 'DIV',
    isContentEditable: false,
    modalOpen: false,
    hasModifier: false,
    scoringLocked: false,
    hasEngine: true,
    inningsOver: false,
    overComplete: false,
  };

  it('allows a plain keypress on the page body while scoring is live', () => {
    expect(shouldHandleScoringKey(base)).toBe(true);
  });

  it('blocks form fields and editable surfaces', () => {
    expect(shouldHandleScoringKey({ ...base, targetTagName: 'INPUT' })).toBe(false);
    expect(shouldHandleScoringKey({ ...base, targetTagName: 'TEXTAREA' })).toBe(false);
    expect(shouldHandleScoringKey({ ...base, targetTagName: 'SELECT' })).toBe(false);
    expect(shouldHandleScoringKey({ ...base, isContentEditable: true })).toBe(false);
  });

  it('blocks when any dialog/modal is open or a modifier is held', () => {
    expect(shouldHandleScoringKey({ ...base, modalOpen: true })).toBe(false);
    expect(shouldHandleScoringKey({ ...base, hasModifier: true })).toBe(false);
  });

  it('blocks when the pad is not scorable', () => {
    expect(shouldHandleScoringKey({ ...base, scoringLocked: true })).toBe(false);
    expect(shouldHandleScoringKey({ ...base, hasEngine: false })).toBe(false);
    expect(shouldHandleScoringKey({ ...base, inningsOver: true })).toBe(false);
    expect(shouldHandleScoringKey({ ...base, overComplete: true })).toBe(false);
  });
});

describe('Wave U2 #19 — score page wiring (source pins)', () => {
  const src = readSrc('src/app/matches/score/[matchId]/client.tsx');

  it('routes keydown through the pure mapper + guard', () => {
    expect(src).toContain('mapScoringKey(e.key)');
    expect(src).toContain('shouldHandleScoringKey({');
  });

  it('shares ONE toggle implementation between pad buttons and keys', () => {
    expect(src).toContain('const handleToggleExtraFlag = (flag: ExtraFlag) => {');
    expect(src).toContain('toggleExtraFlag: handleToggleExtraFlag');
    // both pad trees call it from their modifier buttons
    expect(src.split('onClick={() => handleToggleExtraFlag(item.id as ExtraFlag)}').length - 1).toBe(2);
  });

  it('renders the desktop keyboard legend affordance', () => {
    expect(src).toContain('data-testid="keyboard-shortcuts-toggle"');
    expect(src).toContain('data-testid="keyboard-shortcuts-legend"');
    expect(src).toContain("t('score_keyboard_shortcuts', 'Keyboard shortcuts')");
  });

  it('keeps the score-header theme chip at a 44px target (#17)', () => {
    expect(src).toContain('!min-h-11');
    expect(src).not.toContain('!min-h-[28px]');
  });
});

describe('Wave U2 #19 — wide live viewer (source pins)', () => {
  const src = readSrc('src/app/live/[matchId]/client.tsx');

  it('widens the shell at lg and adds the two-column content grid', () => {
    expect(src).toContain('lg:max-w-6xl');
    expect(src).toContain('lg:grid-cols-[minmax(0,1fr)_minmax(0,380px)]');
    expect(src).toContain('data-testid="live-side-panels"');
  });

  it('defines each panel ONCE and renders the scorecard/graphs panels twice (sheet + aside)', () => {
    expect(src.split('const scorecardPanel =').length - 1).toBe(1);
    expect(src.split('const graphsPanel =').length - 1).toBe(1);
    expect(src.split('scorecardPanel}').length - 1).toBe(2);
    expect(src.split('graphsPanel}').length - 1).toBe(2);
    // the live panel stays single-render (main column / Live tab only)
    expect(src.split('livePanel}').length - 1).toBe(1);
  });
});

describe('Wave U2 #17 — OverBallButton 44px targets', () => {
  it('renders single-char balls at h-11 w-11', () => {
    const html = renderToStaticMarkup(<OverBallButton ball="1" idx={0} onEdit={() => {}} />);
    expect(html).toContain('h-11');
    expect(html).toContain('w-11');
  });

  it('renders multi-char balls at h-11 min-w-11', () => {
    const html = renderToStaticMarkup(<OverBallButton ball="1Wd" idx={0} onEdit={() => {}} />);
    expect(html).toContain('h-11');
    expect(html).toContain('min-w-11');
  });
});

describe('Wave U2 #13 — Quick Start card + Help page', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('renders the three deep-linked steps and the dismiss control', async () => {
    const onDismiss = vi.fn();
    await act(async () => {
      root.render(
        <LanguageProvider>
          <QuickStartCard onDismiss={onDismiss} />
        </LanguageProvider>
      );
    });
    const text = container.textContent ?? '';
    expect(text).toContain('Quick Start');
    expect(text).toContain('Create your teams');
    expect(text).toContain('Start a match');
    expect(text).toContain('Score ball by ball');
    const hrefs = Array.from(container.querySelectorAll('a')).map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('/teams');
    expect(hrefs).toContain('/matches/new');
    expect(hrefs).toContain('/help');
    const dismiss = container.querySelector('button[aria-label="Dismiss quick start"]');
    expect(dismiss).not.toBeNull();
    await act(async () => {
      dismiss!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('renders all seven help sections with their headings', async () => {
    await act(async () => {
      root.render(
        <LanguageProvider>
          <HelpPage />
        </LanguageProvider>
      );
    });
    for (const id of ['live', 'scorers', 'dls', 'wagon', 'backup', 'offline', 'push']) {
      expect(container.querySelector(`[data-testid="help-section-${id}"]`)).not.toBeNull();
    }
    const text = container.textContent ?? '';
    expect(text).toContain('Go Live & sharing a live link');
    expect(text).toContain('Scorer ID, invite links & the scoring claim');
    expect(text).toContain('DLS calculator');
    expect(text).toContain('Wagon wheel shot zones');
    expect(text).toContain('Backup & restore');
    expect(text).toContain('Offline scoring & sync');
    expect(text).toContain('Push notifications & following a team');
  });

  it('pins the Home gate: zero matches + loaded + not dismissed', () => {
    const home = readSrc('src/app/page.tsx');
    expect(home).toContain('totalMatches === 0 && !quickStartDismissed');
    expect(home).toContain("QUICKSTART_DISMISSED_KEY = 'csp_quickstart_dismissed_v1'");
    expect(home).toContain('<QuickStartCard onDismiss={dismissQuickStart} />');
  });

  it('pins the Profile → /help link', () => {
    const profile = readSrc('src/app/profile/page.tsx');
    expect(profile).toContain("router.push('/help')");
    expect(profile).toContain("t('help_title', 'Help & Guide')");
  });
});

describe('Wave U2 #16 — catalogue coverage', () => {
  const PREFIXES = ['quickstart_', 'help_', 'score_kbd_', 'profile_', 'modal_', 'center_', 'score_', 'grounds_'];
  const EXACT = ['score_keyboard_shortcuts', 'live_wicket_word', 'analytics_head_to_head_match'];

  it('every Wave U2 key exists in both dictionaries with non-empty BN', () => {
    const en = TRANSLATIONS.en as Record<string, string>;
    const bn = TRANSLATIONS.bn as Record<string, string>;
    const keys = Object.keys(en).filter(
      (k) => PREFIXES.some((p) => k.startsWith(p)) || EXACT.includes(k)
    );
    // the wave added well over a hundred keys across these prefixes
    expect(keys.length).toBeGreaterThan(100);
    for (const key of keys) {
      expect(typeof bn[key], `BN missing: ${key}`).toBe('string');
      expect(bn[key].trim().length, `BN empty: ${key}`).toBeGreaterThan(0);
      expect(en[key].trim().length, `EN empty: ${key}`).toBeGreaterThan(0);
    }
  });
});
