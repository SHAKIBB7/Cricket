'use client';

/**
 * Wagon Wheel capture (Phase 4) — the optional shot-direction
 * picker shown AFTER a ball has already been scored. The ball is
 * saved identically whether the scorer picks a zone, taps Skip, or
 * simply scores the next ball (the prompt retargets); nothing here
 * blocks the keypad. Layout follows TAIMUR's approved 2026-11-15
 * mockup: field diagram from the striker's viewpoint (mirrored for
 * a left-hander, with an R/L toggle), Skip + Confirm.
 *
 * The RECORDED value is always the semantic zone (0–7, see
 * domain/cricket/wagonWheel.ts) — mirroring changes only what is
 * drawn, never what a tap means.
 */

import React, { useState } from 'react';
import {
  SHOT_ZONE_COUNT,
  SHOT_ZONE_NAMES,
  shotZoneCenterAngle,
} from '@/domain/cricket/wagonWheel';
import { polarPoint, wedgePath } from '@/components/wagon/WagonWheel';
import { PITCH_COLORS, BRAND_HEX, LIVE_HEX } from '@/lib/theme/palette-constants';

type TFn = (key: string, fallback?: string) => string;

function ShotZonePicker({
  runs,
  strikerName,
  leftHanded,
  selected,
  onSelect,
  onConfirm,
  onSkip,
  t,
}: {
  /** Bat runs of the ball this prompt belongs to (heading). */
  runs: number;
  strikerName: string;
  /** Default field orientation from the striker's recorded hand. */
  leftHanded: boolean;
  selected: number | null;
  onSelect: (zone: number | null) => void;
  onConfirm: () => void;
  onSkip: () => void;
  t: TFn;
}) {
  const [lh, setLh] = useState(leftHanded);
  const C = 180;
  const CY = 148;
  const R = 102;

  return (
    <div
      data-testid="shot-zone-picker"
      className="shrink-0 mt-2 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-3 shadow-elev1"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-black text-[var(--foreground)] leading-tight">
            {runs} {runs === 1 ? t('wagon_run', 'RUN') : t('wagon_runs', 'RUNS')} —{' '}
            {t('wagon_which_way', 'which direction did the shot go?')}
          </p>
          <p className="text-sm font-semibold text-[var(--muted-foreground)] mt-0.5">
            {strikerName ? `${strikerName} · ` : ''}
            {t('wagon_tap_field', 'Tap a field zone — optional, Skip is fine')}
          </p>
        </div>
        {/* Orientation toggle: the recorded zone stays semantic;
            this only flips the drawing for a left-handed striker. */}
        <div className="flex shrink-0 rounded-full border border-[var(--border)] overflow-hidden" role="group" aria-label={t('shotzone_batting_hand', 'Batting hand')}>
          {(['R', 'L'] as const).map((h) => {
            const active = (h === 'L') === lh;
            return (
              <button
                key={h}
                type="button"
                data-testid={`zone-hand-${h}`}
                onClick={() => setLh(h === 'L')}
                className={`px-2.5 py-1 text-sm font-black transition-colors ${
                  active
                    ? 'bg-[var(--primary)] text-white'
                    : 'bg-[var(--muted)] text-[var(--muted-foreground)]'
                }`}
              >
                {h}
              </button>
            );
          })}
        </div>
      </div>

      <svg viewBox="0 0 360 296" className="w-full max-w-[340px] mx-auto block mt-1" role="group" aria-label={t('wagon_field', 'Field zones')}>
        <circle cx={C} cy={CY} r={R} fill={PITCH_COLORS.grass} stroke={PITCH_COLORS.grassLine} strokeWidth={2} />
        <circle cx={C} cy={CY} r={R * 0.66} fill="none" stroke={PITCH_COLORS.white} strokeOpacity={0.55} strokeWidth={1.2} />
        {Array.from({ length: SHOT_ZONE_COUNT }, (_, zone) => {
          const angle = shotZoneCenterAngle(zone, lh);
          const isSel = selected === zone;
          return (
            <path
              key={zone}
              data-testid={`zone-wedge-${zone}`}
              d={wedgePath(C, CY, R, angle)}
              fill={isSel ? LIVE_HEX.amber : PITCH_COLORS.grassDeep}
              fillOpacity={isSel ? 0.95 : 0.28}
              stroke={PITCH_COLORS.white}
              strokeOpacity={0.65}
              strokeWidth={1}
              className="cursor-pointer"
              onClick={() => onSelect(isSel ? null : zone)}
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
          const isSel = selected === zone;
          return (
            <text
              key={`zlbl-${zone}`}
              x={pos.x}
              y={pos.y}
              textAnchor={anchor}
              dominantBaseline="middle"
              fontSize={11.5}
              fontWeight={isSel ? 900 : 700}
              fill={isSel ? PITCH_COLORS.labelSelected : PITCH_COLORS.label}
              className="cursor-pointer select-none"
              onClick={() => onSelect(isSel ? null : zone)}
            >
              {SHOT_ZONE_NAMES[zone]}
            </text>
          );
        })}
        {selected !== null &&
          (() => {
            const angle = shotZoneCenterAngle(selected, lh);
            const end = polarPoint(C, CY, R * 0.92, angle);
            return (
              <line
                x1={C}
                y1={CY}
                x2={end.x}
                y2={end.y}
                stroke={LIVE_HEX.amber}
                strokeWidth={3.5}
                strokeLinecap="round"
                pointerEvents="none"
              />
            );
          })()}
      </svg>

      <p className="text-center text-base font-bold text-[var(--muted-foreground)] -mt-1">
        {selected !== null ? (
          <>
            {t('wagon_selected', 'Selected')}:{' '}
            <span className="text-amber-600 font-black">{SHOT_ZONE_NAMES[selected]}</span>
            {' · '}
            {t('wagon_optional_note', 'Skip is always allowed')}
          </>
        ) : (
          t('wagon_none_selected', 'No zone selected — the ball is already saved')
        )}
      </p>

      <div className="grid grid-cols-2 gap-2 mt-2">
        <button
          type="button"
          data-testid="zone-skip"
          onClick={onSkip}
          className="py-2.5 rounded-xl text-sm font-extrabold bg-[var(--muted)] text-[var(--foreground)] border border-[var(--border)] transition-all active:scale-[0.97]"
        >
          {t('wagon_skip', 'Skip')}
        </button>
        <button
          type="button"
          data-testid="zone-confirm"
          onClick={onConfirm}
          disabled={selected === null}
          className="py-2.5 rounded-xl text-sm font-black bg-[var(--primary)] text-white transition-all active:scale-[0.97] disabled:opacity-40 disabled:pointer-events-none"
        >
          {t('wagon_confirm', 'Confirm')} ✓
        </button>
      </div>
    </div>
  );
}

// Wave P (audit #21): memoized — the score page re-renders on
// every ball, and the picker's props (runs, strikerName,
// leftHanded, selected, stable callbacks, t) only change when the
// prompt itself changes.
export default React.memo(ShotZonePicker);
