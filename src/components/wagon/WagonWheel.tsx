'use client';

/**
 * Wagon Wheel display pieces (Phase 4) — shared by the career
 * profile and the live viewer. Pure presentation: callers pass a
 * length-8 runs-per-zone array (semantic zones, see
 * domain/cricket/wagonWheel.ts) and get the SVG wheel (wedges
 * shaded by runs share, a spoke per scoring zone) plus the sorted
 * zone % bars from the approved mockup.
 */

import React, { useId } from 'react';
import {
  SHOT_ZONE_COUNT,
  SHOT_ZONE_NAMES,
  shotZoneCenterAngle,
  shotZoneArc,
} from '@/domain/cricket/wagonWheel';
import { PITCH_COLORS, BRAND_HEX } from '@/lib/theme/palette-constants';

/** Point on a circle for an angle measured clockwise from the top
 * (the wagon-wheel convention used across this feature). */
export function polarPoint(
  cx: number,
  cy: number,
  r: number,
  angleDeg: number,
): { x: number; y: number } {
  const rad = (angleDeg * Math.PI) / 180;
  return { x: cx + r * Math.sin(rad), y: cy - r * Math.cos(rad) };
}

/** SVG path for one zone wedge of a circle, spanning
 * [startAngle, endAngle] (degrees, clockwise from the top) around
 * the centre, where the pitch sits — the layout of TAIMUR's
 * template wagon wheel (2026-12-08). Zone arcs come from
 * shotZoneArc (equal 45° sectors in the template geometry). */
export function wedgePath(cx: number, cy: number, r: number, startAngle: number, endAngle: number): string {
  const p0 = polarPoint(cx, cy, r, startAngle);
  const p1 = polarPoint(cx, cy, r, endAngle);
  return `M ${cx} ${cy} L ${p0.x.toFixed(2)} ${p0.y.toFixed(2)} A ${r} ${r} 0 0 1 ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} Z`;
}

export function WagonWheelFigure({
  runsByZone,
  leftHanded = false,
  label,
}: {
  runsByZone: readonly number[];
  /** Mirror the field for a left-handed batter (capture default;
   * career/live displays use the standard orientation). */
  leftHanded?: boolean;
  label?: string;
}) {
  const gradId = useId();
  const total = runsByZone.reduce((s, r) => s + r, 0);
  const maxRuns = Math.max(0, ...runsByZone);
  const C = 100;
  const R = 96;
  // Striker marker sits just below the pitch's bottom end.
  const STRIKER_DY = 25;
  return (
    <svg
      viewBox="0 0 200 200"
      className="w-full max-w-[300px] mx-auto block"
      role="img"
      aria-label={label ?? 'Wagon wheel'}
    >
      <defs>
        <radialGradient id={gradId} cx="50%" cy="42%" r="75%">
          <stop offset="0%" stopColor={PITCH_COLORS.grassPale} />
          <stop offset="70%" stopColor={PITCH_COLORS.grass} />
          <stop offset="100%" stopColor={PITCH_COLORS.grassDeep} />
        </radialGradient>
      </defs>
      <circle cx={C} cy={C} r={R} fill={`url(#${gradId})`} stroke={PITCH_COLORS.grassLine} strokeWidth={2} />
      <circle cx={C} cy={C} r={R * 0.68} fill="none" stroke={PITCH_COLORS.white} strokeOpacity={0.55} strokeWidth={1.2} />
      {Array.from({ length: SHOT_ZONE_COUNT }, (_, zone) => {
        const runs = runsByZone[zone] ?? 0;
        const arc = shotZoneArc(zone, leftHanded);
        const share = maxRuns > 0 ? runs / maxRuns : 0;
        return (
          <path
            key={zone}
            d={wedgePath(C, C, R, arc.start, arc.end)}
            fill={BRAND_HEX[600]}
            fillOpacity={runs > 0 ? 0.12 + 0.5 * share : 0.03}
            stroke={PITCH_COLORS.white}
            strokeOpacity={0.5}
            strokeWidth={0.8}
          />
        );
      })}
      {Array.from({ length: SHOT_ZONE_COUNT }, (_, zone) => {
        const runs = runsByZone[zone] ?? 0;
        if (runs <= 0 || maxRuns <= 0) return null;
        const angle = shotZoneCenterAngle(zone, leftHanded);
        const end = polarPoint(C, C, 26 + 58 * (runs / maxRuns), angle);
        return (
          <line
            key={`spoke-${zone}`}
            x1={C}
            y1={C}
            x2={end.x}
            y2={end.y}
            stroke={BRAND_HEX[900]}
            strokeWidth={3.2}
            strokeLinecap="round"
            strokeOpacity={0.75}
          />
        );
      })}
      {/* Pitch + striker marker at its bottom end */}
      <rect x={C - 5} y={C - 19} width={10} height={38} rx={2} fill={PITCH_COLORS.strip} stroke={PITCH_COLORS.stripLine} strokeWidth={0.8} />
      <circle cx={C} cy={C + STRIKER_DY} r={3} fill={BRAND_HEX[700]} />
      {Array.from({ length: SHOT_ZONE_COUNT }, (_, zone) => {
        const runs = runsByZone[zone] ?? 0;
        if (runs <= 0 || total <= 0) return null;
        const pct = Math.round((runs / total) * 100);
        if (pct < 8) return null;
        const angle = shotZoneCenterAngle(zone, leftHanded);
        const pos = polarPoint(C, C, R * 0.84, angle);
        return (
          <text
            key={`lbl-${zone}`}
            x={pos.x}
            y={pos.y}
            textAnchor="middle"
            dominantBaseline="middle"
            fontSize={8.5}
            fontWeight={800}
            fill={PITCH_COLORS.deep}
            stroke={PITCH_COLORS.white}
            strokeOpacity={0.75}
            strokeWidth={2.4}
            paintOrder="stroke"
          >
            {SHOT_ZONE_NAMES[zone]} {pct}%
          </text>
        );
      })}
    </svg>
  );
}

/** Zone % bars, strongest first — the mockup's list under the
 * wheel. Only zones with at least one zoned shot appear. */
export function WagonZoneBars({
  runsByZone,
  shotsByZone,
}: {
  runsByZone: readonly number[];
  shotsByZone?: readonly number[];
}) {
  const total = runsByZone.reduce((s, r) => s + r, 0);
  const rows = Array.from({ length: SHOT_ZONE_COUNT }, (_, zone) => ({
    zone,
    runs: runsByZone[zone] ?? 0,
    shots: shotsByZone?.[zone] ?? 0,
  }))
    .filter((r) => r.shots > 0 || r.runs > 0)
    .sort((a, b) => b.runs - a.runs || b.shots - a.shots || a.zone - b.zone);
  if (rows.length === 0 || total <= 0) return null;
  return (
    <div className="space-y-1.5">
      {rows.map((r, i) => {
        const pct = Math.round((r.runs / total) * 100);
        return (
          <div key={r.zone} className="flex items-center gap-2 text-md">
            <span className="w-24 shrink-0 font-bold text-[var(--foreground)] truncate">
              {SHOT_ZONE_NAMES[r.zone]}
            </span>
            <span className="flex-1 h-2.5 rounded-full bg-[var(--muted)] overflow-hidden">
              <span
                className="block h-full rounded-full"
                style={{
                  width: `${pct}%`,
                  backgroundColor: i === 0 ? BRAND_HEX[800] : BRAND_HEX[500],
                  opacity: i === 0 ? 1 : 0.55 + 0.45 * (r.runs / (rows[0].runs || 1)),
                }}
              />
            </span>
            <span className="w-10 shrink-0 text-right font-extrabold tabular-nums text-[var(--foreground)]">
              {pct}%
            </span>
          </div>
        );
      })}
    </div>
  );
}
