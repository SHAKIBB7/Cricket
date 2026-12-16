// @vitest-environment jsdom
/**
 * TAIMUR field reports, 2026-12-07:
 *
 * BUG 1 — the "1st Innings Completed!" chase-setup modal collected
 * the 2nd-innings striker / non-striker / opening bowler through
 * free-text inputs, so the openers could not be picked from the
 * team that bats second (nor the bowler from the fielding team).
 * The three fields now open the unified PlayerSelectionModal with
 * the second innings' squads and route the pick back into the
 * form state.
 *
 * BUG 2 — the wicket flow (OutModal) never asked for the incoming
 * batter's hand, so a left-hander coming in mid-innings was
 * recorded Right-hand (the placeholder default), mis-setting the
 * wagon-wheel orientation for his whole innings. OutModal now
 * carries the same RHB/LHB toggle as the opening flows and the
 * hand is threaded through BallInput.newBatsmanHand into the
 * created player record.
 */
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EventSourcedMatchEngine } from '../domain/cricket/match-engine/EventSourcedMatchEngine';
import { OutModal, type OutConfirmPayload } from '../components/modals/OutModal';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

/* ── Engine: the hand reaches the created record ─────────────── */

function makeEngine() {
  return new EventSourcedMatchEngine({
    teamA: 'Alpha',
    teamB: 'Bravo',
    tossWinner: 'Alpha',
    tossDecision: 'Batting',
    totalOvers: 2,
    strikerName: 'Opener One',
    nonStrikerName: 'Opener Two',
    bowlerName: 'Bowler One',
  });
}

describe('engine — incoming batter hand (Bug 2)', () => {
  it('stores the chosen LHB hand on the incoming batter after a wicket', () => {
    const engine = makeEngine();
    engine.scoreBall({
      runsScored: 0,
      isWicket: true,
      dismissalType: 'Bowled',
      newBatsmanName: 'Lefty Larry',
      newBatsmanHand: 'Left-hand Batsman',
    });
    const inn = engine.currentInnings;
    const incoming = inn.players[inn.strikerIdx];
    expect(incoming.name).toBe('Lefty Larry');
    expect(incoming.battingHand).toBe('Left-hand Batsman');
  });

  it('keeps the Right-hand default when no hand is supplied (legacy balls unchanged)', () => {
    const engine = makeEngine();
    engine.scoreBall({
      runsScored: 0,
      isWicket: true,
      dismissalType: 'Bowled',
      newBatsmanName: 'Righty Rick',
    });
    const inn = engine.currentInnings;
    expect(inn.players[inn.strikerIdx].battingHand).toBe('Right-hand Batsman');
  });

  it('applies the hand at the non-striker end for a run out', () => {
    const engine = makeEngine();
    engine.scoreBall({
      runsScored: 0,
      isWicket: true,
      dismissalType: 'Run Out',
      isStrikerOut: false,
      newBatsmanName: 'Lefty Larry',
      newBatsmanHand: 'Left-hand Batsman',
    });
    const inn = engine.currentInnings;
    const incoming = inn.players[inn.nonStrikerIdx];
    expect(incoming.name).toBe('Lefty Larry');
    expect(incoming.battingHand).toBe('Left-hand Batsman');
  });

  it('stamps newBatsmanHand into the stored ballInput and replay reproduces it', () => {
    const engine = makeEngine();
    engine.scoreBall({
      runsScored: 0,
      isWicket: true,
      dismissalType: 'Bowled',
      newBatsmanName: 'Lefty Larry',
      newBatsmanHand: 'Left-hand Batsman',
    });
    const ballEvent = engine.events.find((e) => e.type === 'BALL_SCORED');
    expect(ballEvent?.payload.ballInput.newBatsmanHand).toBe('Left-hand Batsman');

    const rebuilt = EventSourcedMatchEngine.fromEvents(engine.events);
    const larry = rebuilt.currentInnings.players.find((p) => p.name === 'Lefty Larry');
    expect(larry?.battingHand).toBe('Left-hand Batsman');
  });

  it('a retired-hurt batter who resumes keeps the hand he first came in with', () => {
    const engine = makeEngine();
    // Larry comes in as an LHB…
    engine.scoreBall({
      runsScored: 0,
      isWicket: true,
      dismissalType: 'Bowled',
      newBatsmanName: 'Lefty Larry',
      newBatsmanHand: 'Left-hand Batsman',
    });
    // …retires hurt…
    expect(engine.retirePlayer(true, 'Retire Hurt')).toBe(true);
    // …and is named as the incoming batter at the next wicket. The
    // modal's (default Right-hand) value must NOT overwrite the
    // hand on his existing record.
    engine.scoreBall({
      runsScored: 0,
      isWicket: true,
      dismissalType: 'Run Out',
      isStrikerOut: false,
      newBatsmanName: 'Lefty Larry',
      newBatsmanHand: 'Right-hand Batsman',
    });
    const larry = engine.currentInnings.players.find((p) => p.name === 'Lefty Larry');
    expect(larry?.battingHand).toBe('Left-hand Batsman');
  });

  it('editHistoricalBall can set the hand, preserves it on later edits, and drops it when the incoming batter changes', () => {
    const engine = makeEngine();
    engine.scoreBall({
      runsScored: 0,
      isWicket: true,
      dismissalType: 'Bowled',
      newBatsmanName: 'Lefty Larry',
    });
    expect(
      engine.currentInnings.players[engine.currentInnings.strikerIdx].battingHand
    ).toBe('Right-hand Batsman');

    // Edit supplies the hand → replay stamps it.
    let ok = engine.editHistoricalBall(0, 1, {
      runsScored: 0,
      isWicket: true,
      dismissalType: 'Bowled',
      newBatsmanName: 'Lefty Larry',
      newBatsmanHand: 'Left-hand Batsman',
    });
    expect(ok).toBe(true);
    let larry = engine.currentInnings.players.find((p) => p.name === 'Lefty Larry');
    expect(larry?.battingHand).toBe('Left-hand Batsman');

    // Edit without a hand but the same incoming batter → preserved.
    ok = engine.editHistoricalBall(0, 1, {
      runsScored: 0,
      isWicket: true,
      dismissalType: 'Bowled',
      newBatsmanName: 'Lefty Larry',
    });
    expect(ok).toBe(true);
    larry = engine.currentInnings.players.find((p) => p.name === 'Lefty Larry');
    expect(larry?.battingHand).toBe('Left-hand Batsman');

    // Edit that changes who came in (no hand supplied) → the stored
    // hand belonged to the old batter and is dropped.
    ok = engine.editHistoricalBall(0, 1, {
      runsScored: 0,
      isWicket: true,
      dismissalType: 'Bowled',
      newBatsmanName: 'Righty Rick',
    });
    expect(ok).toBe(true);
    const rick = engine.currentInnings.players.find((p) => p.name === 'Righty Rick');
    expect(rick?.battingHand).toBe('Right-hand Batsman');
  });
});

/* ── OutModal: toggle renders and reaches the confirm payload ── */

const mountedRoots: Root[] = [];

function mountModal(props: React.ComponentProps<typeof OutModal>) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mountedRoots.push(root);
  act(() => {
    root.render(React.createElement(OutModal, props));
  });
}

function clickButtonByText(text: string) {
  const btn = Array.from(document.querySelectorAll('button')).find((b) =>
    (b.textContent || '').includes(text)
  );
  if (!btn) throw new Error(`button not found: ${text}`);
  act(() => {
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

function hasButtonWithText(text: string) {
  return Array.from(document.querySelectorAll('button')).some((b) =>
    (b.textContent || '').includes(text)
  );
}

afterEach(() => {
  while (mountedRoots.length) {
    const root = mountedRoots.pop()!;
    act(() => root.unmount());
  }
  document.body.innerHTML = '';
});

describe('OutModal — incoming batter hand toggle (Bug 2)', () => {
  const baseProps = {
    isOpen: true,
    onClose: () => {},
    strikerName: 'Tamim Iqbal',
    nonStrikerName: 'Litton Das',
    bowlerName: 'Jasprit Bumrah',
    initialDismissalType: 'Bowled' as const,
  };

  it('renders the RHB/LHB toggle with the incoming-batter section', () => {
    mountModal({ ...baseProps, onConfirm: () => {} });
    expect(hasButtonWithText('RHB · Right-hand')).toBe(true);
    expect(hasButtonWithText('LHB · Left-hand')).toBe(true);
  });

  it('includes the chosen LHB hand in the confirm payload', () => {
    const payloads: OutConfirmPayload[] = [];
    mountModal({ ...baseProps, onConfirm: (p) => payloads.push(p) });
    clickButtonByText('LHB · Left-hand');
    clickButtonByText('Confirm Wicket');
    expect(payloads).toHaveLength(1);
    expect(payloads[0].newBatsmanHand).toBe('Left-hand Batsman');
  });

  it('defaults the payload hand to Right-hand when the toggle is untouched', () => {
    const payloads: OutConfirmPayload[] = [];
    mountModal({ ...baseProps, onConfirm: (p) => payloads.push(p) });
    clickButtonByText('Confirm Wicket');
    expect(payloads).toHaveLength(1);
    expect(payloads[0].newBatsmanHand).toBe('Right-hand Batsman');
  });

  it('hides the toggle on the last wicket and sends no hand', () => {
    const payloads: OutConfirmPayload[] = [];
    mountModal({ ...baseProps, isLastWicket: true, onConfirm: (p) => payloads.push(p) });
    expect(hasButtonWithText('LHB · Left-hand')).toBe(false);
    clickButtonByText('Confirm Wicket');
    expect(payloads).toHaveLength(1);
    expect(payloads[0].newBatsmanHand).toBeUndefined();
  });
});

/* ── Source pins: client routing + payload plumbing ──────────── */

describe('score client — innings-transition squad picker (Bug 1)', () => {
  const src = read('src/app/matches/score/[matchId]/client.tsx');

  it('derives both innings-2 squads through the shared helper', () => {
    expect(src).toContain('function squadNamesForTeam(');
    expect(src).toContain(
      'squadNamesForTeam(engine, savedTeams, engine.firstInnings.bowlingTeam)'
    );
    expect(src).toContain('squadNamesForTeam(engine, savedTeams, engine.firstInnings.team)');
    // The mid-innings memos run through the same helper (identical behaviour).
    expect(src).toContain('squadNamesForTeam(engine, savedTeams, engine.currentInnings.team)');
    expect(src).toContain(
      'squadNamesForTeam(engine, savedTeams, engine.currentInnings.bowlingTeam)'
    );
  });

  it('the three transition fields are picker buttons, not free-text inputs', () => {
    expect(src).toContain("openInn2Picker('striker')");
    expect(src).toContain("openInn2Picker('nonStriker')");
    expect(src).toContain("openInn2Picker('bowler')");
    expect(src).not.toContain('value={inn2Striker}');
    expect(src).not.toContain('value={inn2NonStriker}');
    expect(src).not.toContain('value={inn2Bowler}');
    expect(src).not.toContain('setInn2Striker(e.target.value)');
  });

  it('routes picker picks back into the transition form state', () => {
    expect(src).toContain('onSelectPlayer={inn2PickTarget ? handleInn2Pick : handleSelectSquadPlayer}');
    expect(src).toContain('onClose={handlePlayerSelectClose}');
    // The partner already named is ineligible in the other slot.
    expect(src).toContain("reason: 'Opening Partner'");
  });

  it('keeps the placeholder-name fallback when a field is left unpicked', () => {
    expect(src).toContain("inn2Striker.trim() || 'Batter 1'");
    expect(src).toContain("inn2NonStriker.trim() || 'Batter 2'");
    expect(src).toContain("inn2Bowler.trim() || 'Bowler 1'");
  });

  it('threads the OutModal hand into the engine scoreBall call', () => {
    expect(src).toContain('newBatsmanHand: payload.newBatsmanHand');
  });
});

describe('modals — hand payload plumbing (Bug 2)', () => {
  it('OutModal payload carries the hand only when there is an incoming batter', () => {
    const src = read('src/components/modals/OutModal.tsx');
    expect(src).toContain("newBatsmanHand?: 'Right-hand Batsman' | 'Left-hand Batsman'");
    expect(src).toContain('newBatsmanHand: !isLastWicket ? newBatsmanHand : undefined');
  });

  it('HistoricalBallEditModal pre-fills and re-sends the incoming hand', () => {
    const src = read('src/components/modals/HistoricalBallEditModal.tsx');
    // A1: prefill reads ballInput via historicalBallEditPrefill.
    expect(src).toContain('historicalBallEditPrefill(ballEvent.payload)');
    expect(src).toContain('bi.newBatsmanHand');
    expect(src).toContain(
      'newBatsmanHand: isWicket && newBatsmanName.trim() ? newBatsmanHand : undefined'
    );
  });

  it('BallInput declares the hand field', () => {
    const src = read('src/domain/cricket/types.ts');
    expect(src).toContain('newBatsmanHand?: BattingHand');
  });
});
