'use client';

/**
 * Wagon Wheel capture — the OPT-IN shot-direction picker shown
 * AFTER a ball has already been scored (enabled per-device from
 * the Wagon Wheel switch in the Match Info modal; default OFF, see
 * infrastructure/live/wagonWheelFlag.ts). The ball is saved
 * identically whether the scorer picks a zone or taps Skip —
 * nothing here blocks the keypad.
 *
 * TAIMUR's spec (2026-12-06): tapping a zone SELECTS AND COMPLETES
 * immediately — there is no Confirm step. The field diagram is
 * drawn from the striker's viewpoint, mirrored automatically from
 * the striker's recorded batting hand; there is no manual R/L
 * toggle. The RECORDED value is always the semantic zone (0–7,
 * see domain/cricket/wagonWheel.ts) — mirroring changes only what
 * is drawn, never what a tap means.
 *
 * Presentation (TAIMUR, 2026-12-07): a POPUP over the scoreboard —
 * a centred card on a dimmed backdrop that pops in — NOT an
 * in-flow card at the bottom of the scoring column. Tapping the
 * backdrop is the Skip action. Being a fixed overlay, it never
 * disturbs the scoring screen's exact-fit layout.
 *
 * Design (TAIMUR, 2026-12-07): "Enterprise Light" — the design he
 * picked from five enterprise mockups: a fixed white enterprise
 * card (theme-independent, palette in WAGON_PICKER_LIGHT) with a
 * letterspaced eyebrow, stat tiles under the wheel, and the wheel
 * drawn LARGER than the original at his request (R 114 in the
 * 360-wide viewBox).
 *
 * Wheel graphic (TAIMUR, 2026-12-08): his supplied template,
 * used exactly — broadcast orientation (off side LEFT for a
 * right-hander), pale-blue sectors in two tones with white
 * dividers, green pitch in a white halo at the centre, zone
 * names inside their sectors, OFF-SIDE / LEG-SIDE markers on
 * the horizontal. Geometry lives in domain/cricket/wagonWheel.ts.
 */

import React from 'react';
import {
  SHOT_ZONE_COUNT,
  SHOT_ZONE_NAMES,
  shotZoneCenterAngle,
  shotZoneArc,
} from '@/domain/cricket/wagonWheel';
import { polarPoint, wedgePath } from '@/components/wagon/WagonWheel';
import { PITCH_COLORS, BRAND_HEX, WAGON_PICKER_LIGHT } from '@/lib/theme/palette-constants';

type TFn = (key: string, fallback?: string) => string;

function ShotZonePicker({
  runs,
  ballIndex,
  strikerName,
  leftHanded,
  onPick,
  onSkip,
  t,
}: {
  /** Bat runs of the ball this prompt belongs to (heading). */
  runs: number;
  /** 0-based index of the ball within the innings (eyebrow). */
  ballIndex: number;
  strikerName: string;
  /** Field orientation from the striker's recorded hand (automatic). */
  leftHanded: boolean;
  /** A zone tap records the zone and dismisses the prompt. */
  onPick: (zone: number) => void;
  onSkip: () => void;
  t: TFn;
}) {
  const lh = leftHanded;
  // Letter-spacing splits Bengali conjuncts (যুক্তাক্ষর) in every
  // browser engine — the side markers track only in English.
  const markerTracking = /[\u0980-\u09FF]/.test(t('wagon_off_side', 'OFF-SIDE')) ? 0 : 1;
  const C = 180;
  const CY = 148;
  const R = 114;
  const over = Math.floor(ballIndex / 6);
  const ball = (ballIndex % 6) + 1;
  const P = WAGON_PICKER_LIGHT;

  return (
    <div
      data-testid="shot-zone-backdrop"
      className="shot-zone-backdrop fixed inset-0 z-[80] flex items-center justify-center p-3"
      style={{ background: P.scrim }}
      onClick={onSkip}
    >
    <div
      data-testid="shot-zone-picker"
      className="shot-zone-pop w-full max-w-[400px] rounded-2xl border p-4"
      style={{ background: P.card, borderColor: P.border, boxShadow: P.shadow, color: P.ink }}
      onClick={(e) => e.stopPropagation()}
    >
      <p
        className="text-xs font-extrabold uppercase tracking-widest"
        style={{ color: BRAND_HEX[700] }}
      >
        {t('wagon_shot_direction', 'Shot direction')} · {t('wagon_ball', 'Ball')} {over}.{ball}
      </p>
      <p className="text-lg font-black leading-tight mt-1">
        {runs} {runs === 1 ? t('wagon_run', 'RUN') : t('wagon_runs', 'RUNS')} —{' '}
        {t('wagon_which_way', 'which direction did the shot go?')}
      </p>
      <p className="text-sm font-semibold mt-0.5" style={{ color: P.sub }}>
        {strikerName ? `${strikerName} · ` : ''}
        {lh ? 'LHB' : 'RHB'} · {t('wagon_tap_field', 'Tap a field zone to record it — Skip is fine')}
      </p>

      {/* TAIMUR's template wagon wheel (2026-12-08): pale-blue
          sectors in two tones with white dividers, the green pitch
          in a white halo at the centre, zone names INSIDE their
          sectors and OFF-SIDE / LEG-SIDE markers on the horizontal
          (off side LEFT for a right-hander; mirrored for LHB). */}
      <svg viewBox="0 0 360 296" className="w-full block mt-1" role="group" aria-label={t('wagon_field', 'Field zones')}>
        <circle cx={C} cy={CY} r={R} fill={P.sectorPale} stroke={P.border} strokeWidth={1.5} />
        {Array.from({ length: SHOT_ZONE_COUNT }, (_, zone) => {
          const arc = shotZoneArc(zone, lh);
          const deep = zone === 1 || zone === 2 || zone === 5 || zone === 6;
          return (
            <path
              key={zone}
              data-testid={`zone-wedge-${zone}`}
              d={wedgePath(C, CY, R, arc.start, arc.end)}
              fill={deep ? P.sectorDeep : P.sectorPale}
              stroke={P.sectorLine}
              strokeWidth={1.5}
              className="cursor-pointer shot-zone-sector"
              onClick={() => onPick(zone)}
            />
          );
        })}
        {/* Pitch (green, template-style) in its white halo + the
            striker marker at its bottom end */}
        <ellipse cx={C} cy={CY} rx={21} ry={36} fill={P.sectorLine} pointerEvents="none" />
        <rect x={C - 8} y={CY - 26} width={16} height={52} rx={3} fill={PITCH_COLORS.grassDeep} pointerEvents="none" />
        <rect x={C - 8} y={CY - 26} width={16} height={12} rx={3} fill={PITCH_COLORS.grass} pointerEvents="none" />
        <circle cx={C} cy={CY + 32} r={3.6} fill={BRAND_HEX[700]} pointerEvents="none" />
        {/* OFF-SIDE / LEG-SIDE markers — they swap sides with the
            mirror for a left-handed striker */}
        <text
          x={C + (lh ? 1 : -1) * R * 0.6}
          y={CY - 5}
          textAnchor="middle"
          fontSize={10}
          fontWeight={800}
          letterSpacing={markerTracking}
          fill={P.nameInk}
          pointerEvents="none"
        >
          {t('wagon_off_side', 'OFF-SIDE')}
        </text>
        <text
          x={C + (lh ? -1 : 1) * R * 0.6}
          y={CY - 5}
          textAnchor="middle"
          fontSize={10}
          fontWeight={800}
          letterSpacing={markerTracking}
          fill={P.nameInk}
          pointerEvents="none"
        >
          {t('wagon_leg_side', 'LEG-SIDE')}
        </text>
        {/* Zone names inside their sectors, as in the template */}
        {Array.from({ length: SHOT_ZONE_COUNT }, (_, zone) => {
          const angle = shotZoneCenterAngle(zone, lh);
          const pos = polarPoint(C, CY, R * 0.68, angle);
          return (
            <text
              key={`zlbl-${zone}`}
              x={pos.x}
              y={pos.y}
              textAnchor="middle"
              dominantBaseline="middle"
              fontSize={10.5}
              fontWeight={700}
              fill={P.nameInk}
              className="cursor-pointer select-none shot-zone-sector"
              onClick={() => onPick(zone)}
            >
              {SHOT_ZONE_NAMES[zone]}
            </text>
          );
        })}
      </svg>

      <div className="flex gap-2 mt-2">
        {[
          { value: String(runs), label: runs === 1 ? t('wagon_run', 'Run') : t('wagon_runs', 'Runs') },
          { value: lh ? 'LHB' : 'RHB', label: t('wagon_hand', 'Hand') },
          { value: String(SHOT_ZONE_COUNT), label: t('wagon_zones', 'Zones') },
        ].map((tile) => (
          <div
            key={tile.label}
            className="flex-1 rounded-[10px] py-1.5 text-center"
            style={{ background: P.tile }}
          >
            <div className="text-sm font-extrabold leading-tight">{tile.value}</div>
            <div className="text-xs font-bold leading-tight" style={{ color: P.tileLabel }}>
              {tile.label}
            </div>
          </div>
        ))}
      </div>

      <button
        type="button"
        data-testid="zone-skip"
        onClick={onSkip}
        className="w-full mt-3 py-2.5 rounded-[10px] text-sm font-bold border transition-all active:scale-[0.97]"
        style={{ background: P.skipBg, borderColor: P.skipBorder, color: P.ink }}
      >
        {t('wagon_skip', 'Skip')}
      </button>
    </div>
    </div>
  );
}

// Wave P (audit #21): memoized — the score page re-renders on
// every ball, and the picker's props (runs, strikerName,
// leftHanded, stable callbacks, t) only change when the prompt
// itself changes.
export default React.memo(ShotZonePicker);
