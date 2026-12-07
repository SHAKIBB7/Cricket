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
 * 360-wide viewBox, labels tucked to R+10 so nothing clips).
 */

import React from 'react';
import {
  SHOT_ZONE_COUNT,
  SHOT_ZONE_NAMES,
  shotZoneCenterAngle,
  shotZoneArc,
  shotBoundaryPoint,
} from '@/domain/cricket/wagonWheel';
import { wedgePath } from '@/components/wagon/WagonWheel';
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
  const C = 180;
  const CY = 148;
  const R = 114;
  // The striker stands at the pitch's bottom end (the marker dot
  // at CY + 30) — wedges and labels are measured FROM THE STRIKER,
  // not from the middle of the pitch (TAIMUR, 2026-12-08).
  const STRIKER_DY = 30;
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

      {/* viewBox x is shifted -8: with Point/Square Leg now exactly
          square (90°/270°) under the international geometry, the
          end-anchored "Square Leg" label starts a few units left of
          x=0 and would clip — the shift keeps it whole without
          shrinking the wheel. */}
      <svg viewBox="-8 0 360 296" className="w-full block mt-1" role="group" aria-label={t('wagon_field', 'Field zones')}>
        <circle cx={C} cy={CY} r={R} fill={P.field} stroke={BRAND_HEX[700]} strokeWidth={2.5} />
        <circle cx={C} cy={CY} r={R * 0.66} fill="none" stroke={PITCH_COLORS.white} strokeOpacity={0.55} strokeWidth={1.2} />
        {Array.from({ length: SHOT_ZONE_COUNT }, (_, zone) => {
          const arc = shotZoneArc(zone, lh);
          return (
            <path
              key={zone}
              data-testid={`zone-wedge-${zone}`}
              d={wedgePath(C, CY, R, arc.start, arc.end, STRIKER_DY)}
              fill={PITCH_COLORS.grass}
              fillOpacity={0.35}
              stroke={PITCH_COLORS.white}
              strokeOpacity={0.65}
              strokeWidth={1}
              className="cursor-pointer"
              onClick={() => onPick(zone)}
            />
          );
        })}
        {/* Pitch + striker marker */}
        <rect x={C - 6.5} y={CY - 23} width={13} height={46} rx={2} fill={PITCH_COLORS.strip} stroke={PITCH_COLORS.stripLine} strokeWidth={0.8} pointerEvents="none" />
        <circle cx={C} cy={CY + STRIKER_DY} r={3.6} fill={BRAND_HEX[700]} pointerEvents="none" />
        {Array.from({ length: SHOT_ZONE_COUNT }, (_, zone) => {
          const angle = shotZoneCenterAngle(zone, lh);
          const bp = shotBoundaryPoint(C, CY, R, angle, STRIKER_DY);
          const rad = (angle * Math.PI) / 180;
          const pos = { x: bp.x + Math.sin(rad) * 13, y: bp.y - Math.cos(rad) * 13 };
          const dx = Math.sin(rad);
          const anchor = dx > 0.3 ? 'start' : dx < -0.3 ? 'end' : 'middle';
          return (
            <text
              key={`zlbl-${zone}`}
              x={pos.x}
              y={pos.y}
              textAnchor={anchor}
              dominantBaseline="middle"
              fontSize={11}
              fontWeight={700}
              fill={PITCH_COLORS.label}
              className="cursor-pointer select-none"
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
