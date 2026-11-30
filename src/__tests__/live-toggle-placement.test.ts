/**
 * Regression pin — Live broadcast switch placement (owner request 2026-11-30).
 *
 * TAIMUR asked for the Go Live / ON AIR switch to move OFF the top of the
 * scoring screen and INTO the Match Info modal ("ইনফো বাটনের ভিতর"),
 * as the modal's first section. Rules pinned here:
 *  1. The score page renders exactly ONE live switch (role="switch" wired
 *     to handleToggleLive).
 *  2. That switch sits INSIDE the Match Info UnifiedModal, before the
 *     Teams & Format section.
 *  3. The old top-of-screen broadcast card (px-screen-x pt-3 wrapper) is
 *     gone — the score screen top stays clean.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('Live broadcast switch — inside Match Info modal', () => {
  const src = read('src/app/matches/score/[matchId]/client.tsx');

  it('renders exactly one live switch wired to handleToggleLive', () => {
    const switches = src.match(/onClick=\{handleToggleLive\}/g) ?? [];
    expect(switches).toHaveLength(1);
    expect(src).toContain("role=\"switch\"");
    expect(src).toContain("'ON AIR'");
    expect(src).toContain("'Go Live'");
  });

  it('the switch is inside the Match Info modal, before Teams & Format', () => {
    const modalAt = src.indexOf('open={showMatchInfoModal}');
    const switchAt = src.indexOf('onClick={handleToggleLive}');
    const teamsAt = src.indexOf('{/* Teams & Format */}');
    expect(modalAt).toBeGreaterThan(-1);
    expect(switchAt).toBeGreaterThan(modalAt);
    expect(teamsAt).toBeGreaterThan(switchAt);
  });

  it('the old top-of-screen broadcast card is gone', () => {
    expect(src).not.toContain('px-screen-x pt-3');
    expect(src).toContain('broadcast control lives in the Match Info modal');
  });
});
