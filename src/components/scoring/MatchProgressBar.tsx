'use client';

import React from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { MotionNumber } from '@/components/common/MotionNumber';
import { useLanguage } from '@/context/LanguageContext';

export interface MatchProgressBarProps {
  currentBalls: number;
  totalOvers: number;
  crr?: number;
  projectedRuns?: number;
  className?: string;
}

export const MatchProgressBar = React.memo(function MatchProgressBar({
  currentBalls,
  totalOvers,
  className = '',
}: MatchProgressBarProps) {
  const { t } = useLanguage();
  const shouldReduceMotion = useReducedMotion();

  const totalMatchBalls = Number.isFinite(totalOvers) && totalOvers > 0 ? totalOvers * 6 : 120;
  const safeBalls = Number.isFinite(currentBalls) && currentBalls > 0 ? currentBalls : 0;
  const percentage = Math.min(100, Math.max(0, (safeBalls / totalMatchBalls) * 100));

  const oversBowledString = `${Math.floor(safeBalls / 6)}.${safeBalls % 6}`;

  return (
    <div
      className={`w-full flex flex-col gap-1.5 select-none ${className}`}
      role="progressbar"
      aria-valuenow={Math.round(percentage)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={`${t('mp_progress_pre', 'Innings progress:')} ${Math.round(percentage)}%`}
    >
      {/* Integrated background progress (TAIMUR, 2026-12-06): the
          separate bar under the section is gone — the whole panel's
          background fills green left → right with the innings
          percentage. This layer is absolutely positioned against the
          PANEL (the nearest positioned ancestor — this root stays
          static on purpose) so the fill covers the panel's padding
          too, edge to edge. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden rounded-2xl"
      >
        <motion.div
          className="h-full bg-gradient-to-r from-emerald-600/55 via-emerald-500/45 to-emerald-400/55 shadow-[inset_-14px_0_18px_-10px_rgba(110,231,183,0.85)]"
          initial={false}
          animate={{ width: `${percentage}%` }}
          transition={
            shouldReduceMotion
              ? { duration: 0 }
              : {
                  type: 'spring',
                  stiffness: 160,
                  damping: 24,
                }
          }
        />
      </div>

      {/* Stat Row (content above the background fill) */}
      <div className="relative z-10 flex items-center justify-between text-xs font-bold leading-tight select-none">
        {/* Left: INNINGS PROGRESS and immediately to its right: OVER 0.5 / 5 Ov */}
        <div className="flex items-center gap-2.5 sm:gap-4 truncate">
          <span className="text-white/85 uppercase tracking-wider text-sm sm:text-xs font-extrabold">
            {t('mp_innings_progress', 'INNINGS PROGRESS')}
          </span>
          <div className="inline-flex items-center gap-1 num-font text-white text-sm sm:text-xs font-bold [font-variant-numeric:tabular-nums]">
            <span className="text-white/90 uppercase text-xs sm:text-xs tracking-wider">
              {t('sb_over', 'OVER')}
            </span>
            <span className="font-extrabold text-white">
              <MotionNumber value={oversBowledString} mode="cricket-overs" /> / {totalOvers} {t('mp_ov', 'Ov')}
            </span>
          </div>
        </div>

        {/* Right: Actual Innings Completion Percentage (No duplicate CRR / Proj) */}
        <div className="flex items-center gap-1 num-font text-right shrink-0 [font-variant-numeric:tabular-nums]">
          <span className="text-emerald-300 font-extrabold text-sm sm:text-xs">
            <MotionNumber value={Math.round(percentage)} />%
          </span>
        </div>
      </div>
    </div>
  );
});
