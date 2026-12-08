// @vitest-environment jsdom
/**
 * Wagon Wheel opt-in (TAIMUR 2026-12-06) — pins:
 *  1. The per-device preference defaults OFF and round-trips
 *     through localStorage (wagonWheelFlag).
 *  2. The score page carries exactly one Wagon Wheel switch,
 *     inside the Match Info modal's first section (after the Live
 *     broadcast card, before Teams & Format), wired to
 *     handleToggleWagonWheel.
 *  3. The zone prompt can only arm when the preference is on
 *     (armZonePrompt's first statement is the gate), and both
 *     picker render sites receive onPick (tap-to-record) — no
 *     Confirm plumbing survives anywhere.
 *  4. The picker component has no Confirm button and no manual
 *     R/L toggle (orientation is automatic from the striker).
 *  5. The over strips (mobile + desktop) wrap their chips —
 *     no horizontal scrolling — so all 6 legal balls of an over
 *     are visible at once (Item 4 of the fit programme).
 *  6. The new strings exist in EN and BN (i18n parity).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  getWagonWheelEnabled,
  setWagonWheelEnabled,
} from '@/infrastructure/live/wagonWheelFlag';
import { TRANSLATIONS } from '../i18n';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const scoreSrc = read('src/app/matches/score/[matchId]/client.tsx');
const pickerSrc = read('src/components/scoring/ShotZonePicker.tsx');

describe('wagon wheel preference (per-device, default OFF)', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('defaults to OFF when nothing is stored', () => {
    expect(getWagonWheelEnabled()).toBe(false);
  });

  it('round-trips ON and back OFF', () => {
    setWagonWheelEnabled(true);
    expect(getWagonWheelEnabled()).toBe(true);
    setWagonWheelEnabled(false);
    expect(getWagonWheelEnabled()).toBe(false);
  });
});

describe('wagon wheel switch — inside Match Info modal', () => {
  it('renders exactly one wagon switch wired to its handler', () => {
    const toggles = scoreSrc.match(/onClick=\{handleToggleWagonWheel\}/g) ?? [];
    expect(toggles).toHaveLength(1);
    expect(scoreSrc).toContain('data-testid="wagon-wheel-toggle"');
    expect(scoreSrc).toContain("t('score_wagon_wheel', 'Wagon Wheel')");
  });

  it('the switch sits in the modal first section: after Live, before Teams & Format', () => {
    const modalAt = scoreSrc.indexOf('open={showMatchInfoModal}');
    const liveAt = scoreSrc.indexOf('onClick={handleToggleLive}');
    const wagonAt = scoreSrc.indexOf('onClick={handleToggleWagonWheel}');
    const teamsAt = scoreSrc.indexOf('{/* Teams & Format */}');
    expect(modalAt).toBeGreaterThan(-1);
    expect(liveAt).toBeGreaterThan(modalAt);
    expect(wagonAt).toBeGreaterThan(liveAt);
    expect(teamsAt).toBeGreaterThan(wagonAt);
  });

  it('the state defaults OFF and is restored from the device preference', () => {
    expect(scoreSrc).toContain('const [wagonEnabled, setWagonEnabled] = useState(false)');
    expect(scoreSrc).toContain('getWagonWheelEnabled()');
    expect(scoreSrc).toContain('setWagonWheelEnabled(next)');
  });
});

describe('zone prompt gating + tap-to-record wiring', () => {
  it('armZonePrompt refuses to arm while the preference is off', () => {
    const armAt = scoreSrc.indexOf('const armZonePrompt');
    const gateAt = scoreSrc.indexOf('if (!wagonEnabledRef.current)', armAt);
    const scanAt = scoreSrc.indexOf('const counts = new Map', armAt);
    expect(armAt).toBeGreaterThan(-1);
    expect(gateAt).toBeGreaterThan(armAt);
    expect(scanAt).toBeGreaterThan(gateAt);
  });

  it('the single picker mount uses onPick and no Confirm plumbing survives', () => {
    // Bug Hunt 7 (2026-12-08): the picker used to be mounted in
    // BOTH responsive trees (two fixed overlays, duplicate
    // testids in the DOM). It now mounts exactly once at the
    // modal layer, gated away from the selector/transition/wicket
    // flows, and its label index is the LEGAL-ball index while
    // setBallShotZone keeps the all-balls ballIndex.
    const picks = scoreSrc.match(/onPick=\{handleZonePickStable\}/g) ?? [];
    expect(picks).toHaveLength(1);
    expect(scoreSrc).toContain('ballIndex={zonePrompt.legalBallIndex}');
    expect(scoreSrc).not.toContain('handleZoneConfirm');
    expect(scoreSrc).not.toContain('zoneSelected');
    expect(scoreSrc).toContain('engine.setBallShotZone(zonePrompt.inningsNumber, zonePrompt.ballIndex, zone)');
  });

  it('the picker has no Confirm button and no manual hand toggle', () => {
    expect(pickerSrc).not.toContain('zone-confirm');
    expect(pickerSrc).not.toContain('zone-hand-');
    expect(pickerSrc).not.toContain('onConfirm');
    expect(pickerSrc).toContain('onPick(zone)');
    expect(pickerSrc).toContain("data-testid=\"zone-skip\"");
  });
});

describe('over strips are one line — chips never wrap (TAIMUR, 2026-12-06, supersedes the v2.3.3 wrap)', () => {
  const classAfter = (testid: string) => {
    const at = scoreSrc.indexOf(`data-testid="${testid}"`);
    expect(at).toBeGreaterThan(-1);
    const m = scoreSrc.slice(at, at + 400).match(/className="([^"]*)"/);
    return m?.[1] ?? '';
  };

  it('mobile strip is nowrap with horizontal scroll for long overs', () => {
    const cls = classAfter('mobile-over-scroll-container');
    expect(cls).toContain('flex-nowrap');
    expect(cls).toContain('overflow-x-auto');
    expect(cls).not.toContain('flex-wrap');
  });

  it('desktop strip is nowrap with horizontal scroll for long overs', () => {
    const cls = classAfter('desktop-over-scroll-container');
    expect(cls).toContain('flex-nowrap');
    expect(cls).toContain('overflow-x-auto');
    expect(cls).not.toContain('flex-wrap');
  });
});

describe('wagon wheel i18n parity', () => {
  const KEYS = [
    'score_wagon_wheel',
    'score_wagon_wheel_on_desc',
    'score_wagon_wheel_off_desc',
    'wagon_run',
    'wagon_runs',
    'wagon_which_way',
    'wagon_tap_field',
    'wagon_skip',
    'wagon_field',
  ];

  it('every new key exists non-empty in EN and BN', () => {
    const en = TRANSLATIONS.en as Record<string, string>;
    const bn = TRANSLATIONS.bn as Record<string, string>;
    for (const key of KEYS) {
      expect(en[key]?.trim().length ?? 0, `EN missing/empty: ${key}`).toBeGreaterThan(0);
      expect(bn[key]?.trim().length ?? 0, `BN missing/empty: ${key}`).toBeGreaterThan(0);
    }
  });
});
