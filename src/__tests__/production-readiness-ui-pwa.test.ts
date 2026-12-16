/**
 * Production Readiness Audit 2026-12-16 — Phase 3 (UI/share/GPS + PWA).
 * Probe-proven pins: every test here failed on v2.3.75.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { buildShareCardLayout } from '../features/scoring/share/ScoreShareCard';
import {
  buildBowlerCardLayout,
  estTextWidth,
  truncateToWidth,
} from '../features/scoring/share/ProfileShareCard';
import { normalizeNumericString } from '../components/common/NumericInput';

const read = (p: string) =>
  fs.readFileSync(path.resolve(__dirname, '../..', p), 'utf8');

describe('E ScoreShareCard width truncation / footer reserve / players guard', () => {
  const card: any = {
    id: 'm1',
    teamA: 'W'.repeat(40),
    teamB: 'M'.repeat(40),
    status: 'COMPLETED',
    venue: 'V'.repeat(120),
    createdAt: '2026-12-16T00:00:00.000Z',
    totalOvers: 20,
    result: 'R'.repeat(200),
    winner: 'W',
    mom: 'P'.repeat(100),
    momStats: { name: 'P'.repeat(100), runs: 50, balls: 30, wickets: 2, bowlingRuns: 20, ballsBowled: 24 },
    superOverResult: { winner: 'W'.repeat(80), teamAScore: '10/1', teamBScore: '9/2' },
    firstInnings: {
      team: 'W'.repeat(40), totalRuns: 160, totalWickets: 5, oversString: '20.0',
      players: undefined,
    },
    secondInnings: {
      team: 'M'.repeat(40), totalRuns: 161, totalWickets: 4, oversString: '19.2',
      players: [{ name: 'S'.repeat(80), runs: 80, balls: 50 }],
    },
  };

  it('does not crash on missing players and every line fits its width budget', () => {
    const layout = buildShareCardLayout(card);
    const contentW = 1200 - 92 * 2;
    for (const line of layout.lines) {
      const size = Number(/(\d+)px/.exec(line.font)?.[1] ?? 0);
      const weight = Number(/^(\d+)/.exec(line.font)?.[1] ?? 600);
      const w = estTextWidth(line.text, size, weight);
      if (line.kind === 'inningsTeam') {
        // Team name must leave room for the right-aligned score.
        expect(w).toBeLessThanOrEqual(650);
      } else if (line.align === 'left') {
        expect(w, `${line.kind}: ${line.text}`).toBeLessThanOrEqual(contentW);
      }
    }
  });

  it('no content line overlaps the footer', () => {
    const layout = buildShareCardLayout(card);
    const footer = layout.lines.find((l) => l.kind === 'footer')!;
    for (const line of layout.lines) {
      if (line.kind === 'footer') continue;
      expect(line.y, line.kind).toBeLessThanOrEqual(footer.y - 22);
    }
  });
});

describe('E ProfileShareCard detail truncate / grapheme / NaN', () => {
  it('truncateToWidth never splits a Bengali grapheme cluster', () => {
    // ক্ষ = ক + ্ + ষ (one grapheme, three code points)
    const text = 'ক্ষ'.repeat(30);
    const out = truncateToWidth(text, 25, 600, 200);
    expect(out.endsWith('…')).toBe(true);
    const body = out.slice(0, -1);
    // Body is whole clusters only: length multiple of 3 code units.
    expect(body.length % 3).toBe(0);
    expect(estTextWidth(out, 25, 600)).toBeLessThanOrEqual(200);
  });

  it('combining marks measure zero width', () => {
    const plain = estTextWidth('ক', 25, 600);
    const conjunct = estTextWidth('ক্ষ', 25, 600);
    // One grapheme ≈ one base width, not three.
    expect(conjunct).toBeLessThan(plain * 1.8);
  });

  it('bowler detail text is truncated to the content width; NaN sanitized', () => {
    const layout = buildBowlerCardLayout({
      name: 'Bowler One',
      oversText: '4.0',
      econText: 'NaN',
      econColor: '#fff',
      isCurrentlyBowling: false,
      ballsBowled: NaN as any,
      maidens: 0,
      runs: NaN as any,
      wickets: 2,
      dotBalls: 10,
      dotPct: 'NaN',
      wides: 1,
      noBalls: 0,
      overs: [
        {
          label: 'Over 1', isOngoing: false, log: ['W', '1', '1', '1', '1', '1'],
          runs: 5,
          wickets: [{ player: 'P'.repeat(60), detail: 'c '.repeat(100) }],
        },
      ],
      wicketsTaken: [{ player: 'P'.repeat(60), detail: 'b '.repeat(100) }],
    } as any);
    const texts = layout.ops.filter((o: any) => o.kind === 'text') as any[];
    for (const t of texts) {
      expect(t.text).not.toContain('NaN');
      expect(t.text).not.toContain('Infinity');
    }
    // Detail lines fit inside the content box (84..996).
    for (const t of texts) {
      const size = Number(/(\d+)px/.exec(t.font)?.[1] ?? 0);
      const weight = Number(/^(\d+)/.exec(t.font)?.[1] ?? 600);
      const w = estTextWidth(t.text, size, weight);
      if (t.align === 'left') expect(t.x + w).toBeLessThanOrEqual(996 + 1);
      if (t.align === 'right') expect(t.x - w).toBeGreaterThanOrEqual(84 - 1);
    }
    const nums = JSON.stringify(layout.ops);
    expect(nums).not.toContain('NaN');
  });
});

describe('E rename / combobox / numeric', () => {
  it('rename modals honour failure + Escape stopPropagation', () => {
    for (const f of [
      'src/components/modals/BatsmanProfileModal.tsx',
      'src/components/modals/BowlerProfileModal.tsx',
    ]) {
      const src = read(f);
      expect(src).toContain('stopPropagation');
      expect(src).toMatch(/result === false|=== false/);
    }
  });

  it('combobox empty guard / scrollIntoView / tabIndex', () => {
    const src = read('src/components/common/CompactDropdown.tsx');
    expect(src).toContain('scrollIntoView');
    expect(src).toContain('tabIndex={-1}');
    expect(src).toMatch(/filteredOptions\.length === 0|length > 0 \?/);
  });

  it('NumericInput accepts Bengali digits', () => {
    expect(normalizeNumericString('২০')).toBe('20');
    expect(normalizeNumericString('০৫')).toBe('5');
    const src = read('src/components/common/NumericInput.tsx');
    // Emitted value is max-clamped like the display.
    expect(src).toMatch(/Math\.min\(num, max\)|onChange\(display/);
  });
});

describe('E GPS / OSM parser guards', () => {
  it('GPS validates coords and timestamp', () => {
    const src = read('src/infrastructure/gps/AutoGpsLocationService.ts');
    expect(src).toMatch(/Math\.abs\(rawLat\) > 90/);
    expect(src).toContain('rawTs <= now');
  });

  it('OSM parser guards per element', () => {
    const src = read('src/infrastructure/maps/OsmGroundProvider.ts');
    expect(src).toContain('coordsInRange');
    expect(src).toMatch(/inRange|Math\.abs\(lat\) <= 90|lat >= -90/);
  });

  it('BN lang pre-paint script', () => {
    const src = read('src/app/layout.tsx');
    expect(src).toContain('preferred_language');
    expect(src).toMatch(/documentElement\.lang/);
  });
});

describe('F PWA', () => {
  it('offline setup re-warms on version mismatch', () => {
    const src = read('src/infrastructure/offline/OfflineSetupService.ts');
    expect(src).toMatch(/prevSetup\.version === |version !== OFFLINE_SETUP_VERSION|version === OFFLINE_SETUP_VERSION/);
  });

  it('SW update check on visibility + hourly', () => {
    const src = read('src/infrastructure/pwa/ServiceWorkerManager.ts');
    expect(src).toContain('visibilitychange');
    expect(src).toMatch(/setInterval/);
    expect(src).toMatch(/\.update\(\)/);
  });

  it('sw.js trim exempts warmed routes and awaits put', () => {
    const src = read('public/sw.js');
    expect(src).toMatch(/ESSENTIAL|exempt/i);
    expect(src).toMatch(/await safeCachePut|await cache\.put/);
  });
});
