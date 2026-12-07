// @vitest-environment jsdom
/**
 * Wagon Wheel (Phase 4) — render coverage:
 *  - the shared wheel figure + zone bars render with data and
 *    vanish without it;
 *  - the capture picker reports SEMANTIC zones (mirroring the
 *    drawing for a left-hander changes the wedge paths, never the
 *    zone a tap means); since 2026-12-06 a zone tap records
 *    IMMEDIATELY (no Confirm step) and the orientation is fully
 *    automatic from the striker's hand (no manual R/L toggle);
 *  - the career profile shows its Wagon Wheel section only when
 *    the player has zoned shots.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const t = (_key: string, fallback?: string) => fallback ?? _key;

vi.mock('@/context/LanguageContext', () => ({
  useLanguage: () => ({ t, language: 'en' as const }),
}));

vi.mock('@/lib/useShellRouteParam', () => ({
  useShellRouteParam: () => 'n_RIYAD',
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: any) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const career = vi.hoisted(() => ({
  player: null as any,
  wagon: null as any,
}));

vi.mock('@/features/players/careerStats', () => ({
  loadCareerPlayer: async () => career.player,
}));

vi.mock('@/features/players/wagonStats', () => ({
  loadCareerWagon: async () => career.wagon,
}));

vi.mock('@/components/motion/Reveal', () => ({
  RevealGroup: ({ children }: any) => <>{children}</>,
  RevealItem: ({ children }: any) => <>{children}</>,
}));

import { WagonWheelFigure, WagonZoneBars } from '@/components/wagon/WagonWheel';
import ShotZonePicker from '@/components/scoring/ShotZonePicker';
import PlayerProfilePage from '@/app/players/[playerKey]/client';

describe('wagon wheel figure + bars', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('renders wedges, zone labels and % bars with data', () => {
    const runs = [0, 3, 6, 0, 0, 6, 0, 0];
    const shots = [0, 1, 2, 0, 0, 1, 0, 0];
    act(() => {
      root.render(
        <div>
          <WagonWheelFigure runsByZone={runs} />
          <WagonZoneBars runsByZone={runs} shotsByZone={shots} />
        </div>,
      );
    });
    const text = container.textContent ?? '';
    expect(container.querySelectorAll('svg path').length).toBe(8);
    expect(text).toContain('Cover');
    expect(text).toContain('Midwicket');
    expect(text).toContain('40%'); // 6 of 15 runs, both top zones
    expect(text).toContain('20%'); // Point: 3 of 15
  });

  it('bars render nothing when there are no zoned shots', () => {
    act(() => {
      root.render(<WagonZoneBars runsByZone={[0, 0, 0, 0, 0, 0, 0, 0]} shotsByZone={[0, 0, 0, 0, 0, 0, 0, 0]} />);
    });
    expect(container.textContent ?? '').toBe('');
  });
});

describe('shot zone capture picker', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function renderPicker(props: Partial<React.ComponentProps<typeof ShotZonePicker>> = {}) {
    const handlers = {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    };
    act(() => {
      root.render(
        <ShotZonePicker
          runs={4}
          ballIndex={4}
          strikerName="RIYAD"
          leftHanded={false}
          t={t}
          {...handlers}
          {...props}
        />,
      );
    });
    return handlers;
  }

  it('shows all 8 zones, the runs heading and Skip; a wedge tap records the semantic zone immediately', () => {
    const h = renderPicker();
    expect(container.querySelectorAll('[data-testid^="zone-wedge-"]')).toHaveLength(8);
    expect(container.textContent).toContain('4 RUNS');
    // Enterprise Light design (TAIMUR's mock pick, 2026-12-07):
    // eyebrow carries the ball label, stat tiles sit under the wheel.
    expect(container.textContent).toContain('Ball 0.5');
    expect(container.textContent).toContain('RHB');
    expect(container.textContent).toContain('Zones');
    // TAIMUR's template wheel (2026-12-08): side markers present.
    expect(container.textContent).toContain('OFF-SIDE');
    expect(container.textContent).toContain('LEG-SIDE');
    expect(container.textContent).toContain('Third Man');
    expect(container.textContent).toContain('Fine Leg');
    // TAIMUR 2026-12-06: no Confirm step and no manual hand toggle.
    expect(container.querySelector('[data-testid="zone-confirm"]')).toBeNull();
    expect(container.querySelector('[data-testid^="zone-hand-"]')).toBeNull();
    const cover = container.querySelector('[data-testid="zone-wedge-2"]')!;
    act(() => {
      cover.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    // One tap = recorded (the parent dismisses the prompt).
    expect(h.onPick).toHaveBeenCalledWith(2);
    expect(h.onPick).toHaveBeenCalledTimes(1);
    const skip = container.querySelector('[data-testid="zone-skip"]')!;
    act(() => {
      (skip as HTMLButtonElement).click();
    });
    expect(h.onSkip).toHaveBeenCalled();
  });

  it('mirrors the drawing automatically for a left-hander without changing zone semantics', () => {
    renderPicker();
    const pointBefore = container
      .querySelector('[data-testid="zone-wedge-1"]')!
      .getAttribute('d');
    // Re-render as a left-hander: the Point wedge's path mirrors
    // with NO toggle interaction — orientation is automatic.
    const h = renderPicker({ leftHanded: true });
    const pointAfter = container
      .querySelector('[data-testid="zone-wedge-1"]')!
      .getAttribute('d');
    expect(pointAfter).not.toBe(pointBefore);
    // A tap on the (mirrored) Point wedge still means zone 1.
    const point = container.querySelector('[data-testid="zone-wedge-1"]')!;
    act(() => {
      point.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(h.onPick).toHaveBeenCalledWith(1);
  });
});

describe('player profile wagon section', () => {
  let container: HTMLDivElement;
  let root: Root;

  const careerPlayer = {
    key: 'n_RIYAD',
    playerId: null,
    name: 'RIYAD',
    nameVariants: ['RIYAD'],
    teams: ['HUNGRY XI'],
    matchesPlayed: 3,
    momCount: 0,
    batting: {
      matches: 3, innings: 3, notOuts: 1, runs: 120, highScore: 58,
      highScoreNotOut: true, average: 60, strikeRate: 150, hundreds: 0,
      fifties: 1, fours: 10, sixes: 4, ducks: 0,
    },
    bowling: {
      matches: 3, innings: 2, balls: 24, maidens: 0, runs: 30, wickets: 2,
      bestWickets: 2, bestRuns: 18, average: 15, economy: 7.5, strikeRate: 12,
    },
    fielding: { catches: 1, stumpings: 0, runOuts: 0, total: 1 },
    appearances: [],
  };

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    career.player = careerPlayer;
    career.wagon = null;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function mountProfile() {
    await act(async () => {
      root.render(<PlayerProfilePage />);
    });
    // Let the load effects (career, then wagon) settle.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  }

  it('shows the wagon wheel section with insight when zoned shots exist', async () => {
    career.wagon = {
      runsByZone: [0, 3, 6, 0, 0, 6, 0, 0],
      shotsByZone: [0, 1, 2, 0, 0, 1, 0, 0],
      totalRuns: 15,
      totalShots: 4,
    };
    await mountProfile();
    const text = container.textContent ?? '';
    expect(text).toContain('Wagon Wheel');
    expect(text).toContain('Strongest zone');
    expect(text).toContain('Cover (40%)');
  });

  it('hides the section entirely when the player has no zoned shots', async () => {
    career.wagon = null;
    await mountProfile();
    const text = container.textContent ?? '';
    expect(text).toContain('RIYAD'); // page itself rendered
    expect(text).not.toContain('Wagon Wheel');
  });
});
