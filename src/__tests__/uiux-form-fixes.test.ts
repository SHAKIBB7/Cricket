import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

/**
 * UI/UX audit fixes (2026-12-14, TAIMUR: "সব gap fix করো",
 * contrast option B). Pins:
 *  B4 input-only border token >= 3:1 on bg/card/muted, both themes,
 *     while card/divider --border stays soft (unchanged values).
 *  B6 autocomplete on auth + search inputs.
 *  B2 min-h-[44px] on the previously-short inputs.
 *  B3 standard focus ring (ring-2 emerald-500/40) on fixed inputs.
 *  B1 label id/htmlFor pairing on auth/team/tournament forms.
 *  B5 error id + aria-describedby + aria-invalid wiring.
 */

const read = (p: string) => fs.readFileSync(path.resolve(process.cwd(), p), 'utf-8');
const css = read('src/app/globals.css');

function themeTokens(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  expect(start, `theme block ${selector} exists`).toBeGreaterThanOrEqual(0);
  const block = css.slice(start, css.indexOf('}', start));
  const tokens: Record<string, string> = {};
  for (const m of block.matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    tokens[m[1]] = m[2];
  }
  return tokens;
}

function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const f = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(fg: string, bg: string): number {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

describe('B4: input border contrast (option B)', () => {
  for (const [theme, selector] of [['light', ':root'], ['dark', '.dark']] as const) {
    const t = themeTokens(selector);
    it(`${theme} --input-border >= 3:1 on background/card/muted`, () => {
      expect(t['input-border']).toBeTruthy();
      for (const surface of ['background', 'card', 'muted']) {
        expect(
          contrast(t['input-border'], t[surface]),
          `${theme} input-border on ${surface}`,
        ).toBeGreaterThanOrEqual(3);
      }
    });
  }

  it('card/divider --border stays soft (option B touches inputs only)', () => {
    expect(themeTokens(':root')['border']).toBe('#9ebcab');
    expect(themeTokens('.dark')['border']).toBe('#3d5c4a');
    expect(themeTokens(':root')['input-border']).toBe('#74937f');
    expect(themeTokens('.dark')['input-border']).toBe('#527a66');
  });

  it('.input-field uses the input border + standard ring', () => {
    const block = css.slice(css.indexOf('.input-field'));
    expect(block).toContain('border-[var(--input-border)]');
    expect(block).toContain('focus:ring-2 focus:ring-emerald-500/40');
  });
});

describe('B6/B1/B2/B5: auth form (profile page)', () => {
  const profile = read('src/app/profile/page.tsx');

  it('autocomplete attributes for password managers', () => {
    expect(profile).toContain('autoComplete="email"');
    expect(profile).toContain("'new-password' : 'current-password'");
    expect(profile).toContain('autoComplete="name"');
  });

  it('visible labels paired with inputs', () => {
    for (const id of ['auth-display-name', 'auth-email', 'auth-password']) {
      expect(profile).toContain(`htmlFor="${id}"`);
      expect(profile).toContain(`id="${id}"`);
    }
  });

  it('auth inputs are at least 44px tall with the standard ring', () => {
    const authSection = profile.slice(profile.indexOf('auth-display-name'));
    expect(authSection.match(/min-h-\[44px\]/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
    expect(authSection).toContain('focus:ring-2 focus:ring-emerald-500/40');
  });

  it('email error is wired with id + describedby + invalid + icon', () => {
    expect(profile).toContain('id="auth-email-error"');
    expect(profile).toContain("'auth-email-error' : undefined");
    expect(profile).toContain('aria-invalid={emailError ? true : undefined}');
  });
});

describe('B1/B2/B5: team + tournament forms', () => {
  const teams = read('src/app/teams/page.tsx');
  const tournaments = read('src/app/tournaments/page.tsx');

  it('labels paired (name/manager/squad slots, tournament name/overs/meetings)', () => {
    for (const id of ['team-name', 'team-manager']) {
      expect(teams).toContain(`htmlFor="${id}"`);
      expect(teams).toContain(`id="${id}"`);
    }
    expect(teams).toContain('htmlFor={`team-player-${index}`}');
    expect(teams).toContain('id={`team-player-${index}`}');
    for (const id of ['tournament-name', 'tournament-match-overs', 'tournament-meetings']) {
      expect(tournaments).toContain(`htmlFor="${id}"`);
      expect(tournaments).toContain(`id="${id}"`);
    }
  });

  it('previously-short inputs raised to 44px', () => {
    expect(teams).not.toContain('min-h-[38px]');
    expect(teams).not.toContain('min-h-[42px]');
    expect(tournaments).not.toContain('min-h-[42px]');
    const fixture = read('src/app/tournaments/[id]/client.tsx');
    expect(fixture).toContain('min-h-[44px] rounded-xl border border-[var(--input-border)]');
    expect(fixture).toContain('min-h-[44px] flex-1 min-w-[140px]');
    const grounds = read('src/app/grounds/page.tsx');
    expect(grounds).toContain('min-h-[44px]');
  });

  it('form errors wired to the name field', () => {
    expect(teams).toContain('id="team-form-error"');
    expect(teams).toContain("'team-form-error' : undefined");
    expect(tournaments).toContain('id="tournament-form-error"');
    expect(tournaments).toContain("'tournament-form-error' : undefined");
  });
});

describe('B3/B6: search inputs', () => {
  it('discovery + players search have the standard ring (not border-only)', () => {
    for (const file of ['src/components/live/PublicTournamentsList.tsx', 'src/app/players/page.tsx']) {
      const src = read(file);
      expect(src, file).toContain('focus:ring-2 focus:ring-emerald-500/40');
      expect(src, file).toContain('border-[var(--input-border)]');
      expect(src, file).toContain('autoComplete="off"');
    }
  });

  it('grounds + history search have aria-label and autocomplete off', () => {
    for (const file of ['src/app/grounds/page.tsx', 'src/app/matches/history/page.tsx']) {
      const src = read(file);
      expect(src, file).toContain('autoComplete="off"');
      expect(src, file).toContain('aria-label=');
    }
  });
});
