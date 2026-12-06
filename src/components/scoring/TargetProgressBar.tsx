'use client';

import React from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { MotionNumber } from '@/components/common/MotionNumber';
import { useLanguage } from '@/context/LanguageContext';

export interface TargetProgressBarProps {
  currentRuns: number;
  targetRuns: number;
  ballsRemaining: number;
  totalOvers: number;
  rrr: number;
  isDlsApplied?: boolean;
  isMatchCompleted?: boolean;
  className?: string;
}

export const TargetProgressBar = React.memo(function TargetProgressBar({
  currentRuns,
  targetRuns,
  ballsRemaining,
  totalOvers,
  rrr,
  isDlsApplied = false,
  isMatchCompleted = false,
  className = '',
}: TargetProgressBarProps) {
  const { t } = useLanguage();
  const shouldReduceMotion = useReducedMotion();

  const safeTarget = Number.isFinite(targetRuns) && targetRuns > 0 ? targetRuns : 0;
  const safeCurrent = Number.isFinite(currentRuns) && currentRuns > 0 ? currentRuns : 0;
  const safeBalls = Number.isFinite(ballsRemaining) && ballsRemaining > 0 ? ballsRemaining : 0;
  const neededRuns = Math.max(0, safeTarget - safeCurrent);

  const percentage = safeTarget > 0 ? Math.min(100, Math.max(0, (safeCurrent / safeTarget) * 100)) : 0;
  const isTargetAchieved = safeTarget > 0 && safeCurrent >= safeTarget;

  // Chase colour language (same tiers the old bar used): blue early,
  // teal mid-chase, emerald late, bright green when the target falls.
  const fillGradient = isTargetAchieved
    ? 'from-emerald-400/60 via-emerald-400/50 to-green-300/60 shadow-[inset_-14px_0_18px_-10px_rgba(110,231,183,0.9)]'
    : percentage >= 80
      ? 'from-emerald-500/55 via-emerald-500/45 to-emerald-400/55 shadow-[inset_-14px_0_18px_-10px_rgba(110,231,183,0.85)]'
      : percentage >= 50
        ? 'from-teal-500/55 via-teal-500/45 to-emerald-400/55 shadow-[inset_-14px_0_18px_-10px_rgba(94,234,212,0.85)]'
        : 'from-blue-500/55 via-blue-500/45 to-teal-400/55 shadow-[inset_-14px_0_18px_-10px_rgba(96,165,250,0.85)]';

  return (
    <div
      className={`w-full flex flex-col gap-1.5 select-none ${className}`}
      role="progressbar"
      aria-valuenow={Math.round(percentage)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={`${t('tp_progress_pre', 'Target progress:')} ${Math.round(percentage)}%`}
    >
      {/* Integrated background progress (TAIMUR, 2026-12-06 — applied
          to the chase after he found the 2nd innings still had the old
          bar): the separate track under the section is gone; the
          whole panel background fills left → right with the chase
          percentage. This layer anchors to the PANEL (nearest
          positioned ancestor — this root stays static on purpose). */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden rounded-2xl"
      >
        <motion.div
          className={`h-full bg-gradient-to-r transition-colors ${fillGradient}`}
          initial={false}
          animate={{
            width: `${percentage}%`,
          }}
          transition={
            shouldReduceMotion
              ? { duration: 0 }
              : {
                  type: 'spring',
                  stiffness: 180,
                  damping: 24,
                }
          }
        />
      </div>

      {/* Stat Row (content above the background fill) */}
      <div className="relative z-10 flex items-center justify-between text-xs font-bold leading-tight">
        <div className="flex items-center gap-1.5 truncate">
          <span className="text-white/80 uppercase tracking-wider text-xs sm:text-xs">
            {isDlsApplied ? t('tp_dls_chase', 'DLS Chase') : t('tp_chase', 'Chase Progress')}
          </span>
          <span className="text-white/40">•</span>
          <span className="num-font text-white text-sm sm:text-xs font-black">
            <MotionNumber value={Math.round(percentage)} />%
          </span>
        </div>

        <div className="flex items-center gap-2 num-font text-right shrink-0">
          {isMatchCompleted ? (
            <span className="text-white/80 text-xs sm:text-xs font-semibold px-2 py-0.5 rounded-full bg-white/15">
              {t('tp_concluded', 'Innings Concluded')}
            </span>
          ) : isTargetAchieved ? (
            <span className="text-emerald-300 text-xs sm:text-xs font-black px-2 py-0.5 rounded-full bg-emerald-500/25 border border-emerald-400/30">
              {t('tp_achieved', 'Target Achieved')}
            </span>
          ) : (
            <span className="text-white/90 text-xs sm:text-xs">
              {t('tp_need', 'Need')} <span className="text-emerald-300 font-black"><MotionNumber value={neededRuns} /></span> {t('tp_from', 'from')}{' '}
              <span className="text-white font-black"><MotionNumber value={safeBalls} /></span>{t('tp_b_suffix', 'b')}
              <span className="text-white/50 px-1 font-light">|</span>
              <span className="text-white/90">{t('rrr', 'RRR')}:</span>{' '}
              <span className="text-emerald-300 font-black"><MotionNumber value={rrr.toFixed(2)} mode="decimal" /></span>
            </span>
          )}
        </div>
      </div>
    </div>
  );
});
