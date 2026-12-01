// @vitest-environment jsdom
/**
 * Wagon Wheel (Phase 4) — render coverage:
 *  - the shared wheel figure + zone bars render with data and
 *    vanish without it;
 *  - the capture picker reports SEMANTIC zones (mirroring the
 *    drawing for a left-hander changes the wedge paths, never the
 *    zone a tap means), and Skip/Confirm behave;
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
      onSelect: vi.fn(),
      onConfirm: vi.fn(),
      onSkip: vi.fn(),
    };
    act(() => {
      root.render(
        <ShotZonePicker
          runs={4}
          strikerName="RIYAD"
          leftHanded={false}
          selected={null}
          t={t}
          {...handlers}
          {...props}
        />,
      );
    });
    return handlers;
  }

  it('shows all 8 zones, the runs heading and Skip; a wedge tap reports the semantic zone', () => {
    const h = renderPicker();
    expect(container.querySelectorAll('[data-testid^="zone-wedge-"]')).toHaveLength(8);
    expect(container.textContent).toContain('4 RUNS');
    expect(container.textContent).toContain('Third Man');
    expect(container.textContent).toContain('Fine Leg');
    const cover = container.querySelector('[data-testid="zone-wedge-2"]')!;
    act(() => {
      cover.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(h.onSelect).toHaveBeenCalledWith(2);
    const skip = container.querySelector('[data-testid="zone-skip"]')!;
    act(() => {
      (skip as HTMLButtonElement).click();
    });
    expect(h.onSkip).toHaveBeenCalled();
    // Confirm stays disabled until a zone is picked.
    expect(
      (container.querySelector('[data-testid="zone-confirm"]') as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('mirrors the drawing for a left-hander without changing zone semantics', () => {
    renderPicker();
    const pointBefore = container
      .querySelector('[data-testid="zone-wedge-1"]')!
      .getAttribute('d');
    const toggle = container.querySelector('[data-testid="zone-hand-L"]')!;
    act(() => {
      (toggle as HTMLButtonElement).click();
    });
    const pointAfter = container
      .querySelector('[data-testid="zone-wedge-1"]')!
      .getAttribute('d');
    expect(pointAfter).not.toBe(pointBefore);
    // A tap on the (now mirrored) Point wedge still means zone 1.
    const h = renderPicker({ leftHanded: true });
    const point = container.querySelector('[data-testid="zone-wedge-1"]')!;
    act(() => {
      point.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(h.onSelect).toHaveBeenCalledWith(1);
  });

  it('defaults the orientation from the striker hand prop', () => {
    renderPicker({ leftHanded: true });
    const leftBtn = container.querySelector('[data-testid="zone-hand-L"]')!;
    expect(leftBtn.className).toContain('bg-[var(--primary)]');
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
