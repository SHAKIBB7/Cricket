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
 * in-flow card at the bottom of the scoring column (the original
 * layout, which pushed it below the keypad). Tapping the backdrop
 * is the Skip action. Being a fixed overlay, it also never
 * disturbs the scoring screen's exact-fit layout.
 */

import React from 'react';
import {
  SHOT_ZONE_COUNT,
  SHOT_ZONE_NAMES,
  shotZoneCenterAngle,
} from '@/domain/cricket/wagonWheel';
import { polarPoint, wedgePath } from '@/components/wagon/WagonWheel';
import { PITCH_COLORS, BRAND_HEX } from '@/lib/theme/palette-constants';

type TFn = (key: string, fallback?: string) => string;

function ShotZonePicker({
  runs,
  strikerName,
  leftHanded,
  onPick,
  onSkip,
  t,
}: {
  /** Bat runs of the ball this prompt belongs to (heading). */
  runs: number;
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
  const R = 102;

  return (
    <div
      data-testid="shot-zone-backdrop"
      className="shot-zone-backdrop fixed inset-0 z-[80] flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      onClick={onSkip}
    >
    <div
      data-testid="shot-zone-picker"
      className="shot-zone-pop w-full max-w-[380px] rounded-2xl border border-[var(--border)] bg-[var(--card)] p-3 shadow-elev2"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="min-w-0">
        <p className="text-sm font-black text-[var(--foreground)] leading-tight">
          {runs} {runs === 1 ? t('wagon_run', 'RUN') : t('wagon_runs', 'RUNS')} —{' '}
          {t('wagon_which_way', 'which direction did the shot go?')}
        </p>
        <p className="text-sm font-semibold text-[var(--muted-foreground)] mt-0.5">
          {strikerName ? `${strikerName} · ` : ''}
          {t('wagon_tap_field', 'Tap a field zone to record it — Skip is fine')}
        </p>
      </div>

      <svg viewBox="0 0 360 296" className="w-full max-w-[340px] mx-auto block mt-1" role="group" aria-label={t('wagon_field', 'Field zones')}>
        <circle cx={C} cy={CY} r={R} fill={PITCH_COLORS.grass} stroke={PITCH_COLORS.grassLine} strokeWidth={2} />
        <circle cx={C} cy={CY} r={R * 0.66} fill="none" stroke={PITCH_COLORS.white} strokeOpacity={0.55} strokeWidth={1.2} />
        {Array.from({ length: SHOT_ZONE_COUNT }, (_, zone) => {
          const angle = shotZoneCenterAngle(zone, lh);
          return (
            <path
              key={zone}
              data-testid={`zone-wedge-${zone}`}
              d={wedgePath(C, CY, R, angle)}
              fill={PITCH_COLORS.grassDeep}
              fillOpacity={0.28}
              stroke={PITCH_COLORS.white}
              strokeOpacity={0.65}
              strokeWidth={1}
              className="cursor-pointer"
              onClick={() => onPick(zone)}
            />
          );
        })}
        {/* Pitch + striker marker */}
        <rect x={C - 6} y={CY - 21} width={12} height={42} rx={2} fill={PITCH_COLORS.strip} stroke={PITCH_COLORS.stripLine} strokeWidth={0.8} pointerEvents="none" />
        <circle cx={C} cy={CY + 27} r={3.4} fill={BRAND_HEX[700]} pointerEvents="none" />
        {Array.from({ length: SHOT_ZONE_COUNT }, (_, zone) => {
          const angle = shotZoneCenterAngle(zone, lh);
          const pos = polarPoint(C, CY, R + 17, angle);
          const dx = Math.sin((angle * Math.PI) / 180);
          const anchor = dx > 0.3 ? 'start' : dx < -0.3 ? 'end' : 'middle';
          return (
            <text
              key={`zlbl-${zone}`}
              x={pos.x}
              y={pos.y}
              textAnchor={anchor}
              dominantBaseline="middle"
              fontSize={11.5}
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

      <button
        type="button"
        data-testid="zone-skip"
        onClick={onSkip}
        className="w-full mt-1 py-2.5 rounded-xl text-sm font-extrabold bg-[var(--muted)] text-[var(--foreground)] border border-[var(--border)] transition-all active:scale-[0.97]"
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
