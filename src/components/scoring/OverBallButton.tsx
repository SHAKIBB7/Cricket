'use client';

import React from 'react';
import { motion } from 'framer-motion';
import { useLongPress } from '@/hooks/useLongPress';
import { isPenaltyLogEntry } from '@/lib/overLogEdit';

export interface OverBallButtonProps {
  ball: string;
  idx: number;
  onEdit: (idx: number) => void;
  isDesktop?: boolean;
}

export function OverBallButton({
  ball,
  idx,
  onEdit,
  isDesktop = false,
}: OverBallButtonProps) {
  const { handlers, isPressing } = useLongPress(() => onEdit(idx), {
    threshold: 1000,
    moveThreshold: 10,
    hapticFeedback: true,
    hapticPattern: 50,
  });

  const isWkt = ball === 'W' || ball.includes('Out') || ball.includes('+W');
  const isSix = ball === '6' || ball.endsWith('6');
  const isFour = ball === '4' || ball.endsWith('4');
  const isExtra = ball.startsWith('Wd') || ball.startsWith('Nb');
  const isDot = ball === '0';
  const isMultiChar = ball.length > 1;

  const colorClasses = isWkt
    ? 'bg-red-600 text-white border-red-500 shadow-red-600/20'
    : isSix
    ? 'bg-purple-600 text-white border-purple-500 shadow-purple-600/20'
    : isFour
    ? 'bg-blue-600 text-white border-blue-500 shadow-blue-600/20'
    : isExtra
    ? 'bg-amber-500 text-slate-950 border-amber-400 shadow-amber-500/20'
    : isDot
    ? 'bg-[var(--muted)] text-[var(--foreground)] border-[var(--border)]'
    : 'bg-[var(--primary)] text-[var(--primary-foreground)] border-emerald-500 shadow-emerald-600/20';

  // Wave U2 (audit #17) set every delivery pill to a full 44px
  // disc; TAIMUR (2026-12-06) found the 44px disc dwarfed its
  // label, so on MOBILE the VISUAL disc is now 30px
  // (h-[30px] / w-[30px] / min-w-[30px]) with the label back at
  // 12px — colours/borders/shadows (the 3D look) unchanged. The
  // EFFECTIVE touch / long-press target stays ≥44px via the
  // ::before hit-area expansion on the button below
  // (before:-inset-1.5 + before:min-w-[44px] /
  // before:min-h-[44px]: the pseudo-element is at least 44×44
  // regardless of the 30px disc). Desktop keeps the 44px discs.
  const sizeClasses = isDesktop
    ? `h-11 ${
        isMultiChar
          ? 'min-w-11 px-2.5 text-xs'
          : 'w-11 aspect-square text-sm'
      }`
    : `h-[30px] ${
        isMultiChar
          ? 'min-w-[30px] px-2 text-[12px]'
          : 'w-[30px] aspect-square text-[12px]'
      }`;

  const titleText = isDesktop
    ? `Delivery ${idx + 1}: ${ball} (Long press to edit)`
    : `Ball ${idx + 1}: ${ball} (Long press to edit)`;

  const ariaLabel = `${isDesktop ? 'Delivery' : 'Ball'} ${idx + 1}: ${ball}. Long press for 1 second to edit.`;

  // F8-A: penalty markers (+5P / -5P) are not deliveries — render a plain,
  // non-interactive chip (no long-press edit, no button semantics).
  if (isPenaltyLogEntry(ball)) {
    return (
      <motion.div
        layout="position"
        data-testid={isDesktop ? `desktop-over-penalty-${idx}` : `over-penalty-${idx}`}
        initial={{ opacity: 0, scale: 0.7 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.7 }}
        transition={{ duration: 0.18, ease: 'easeOut' }}
        title={`Penalty runs: ${ball}`}
        aria-label={`Penalty runs ${ball}. Not a delivery.`}
        className={`${sizeClasses} rounded-full flex items-center justify-center font-black shrink-0 leading-none text-center select-none border border-dashed border-amber-500/70 text-amber-600 dark:text-amber-400 bg-amber-500/10`}
      >
        {ball}
      </motion.div>
    );
  }

  return (
    <motion.button
      layout="position"
      data-testid={isDesktop ? `desktop-over-ball-${idx}` : `over-ball-${idx}`}
      initial={{ opacity: 0, scale: 0.7, x: isDesktop ? 15 : 12 }}
      animate={{
        opacity: 1,
        scale: isPressing ? 0.92 : 1,
        x: 0,
      }}
      exit={{ opacity: 0, scale: 0.7, x: isDesktop ? -15 : -12 }}
      transition={{ duration: isPressing ? 0.15 : 0.18, ease: 'easeOut' }}
      type="button"
      {...handlers}
      title={titleText}
      aria-label={ariaLabel}
      style={{
        WebkitTouchCallout: 'none',
        userSelect: 'none',
        touchAction: 'pan-x',
      }}
      className={`${sizeClasses} rounded-full flex items-center justify-center font-black shrink-0 leading-none text-center hover:scale-105 active:scale-95 transition-transform cursor-pointer shadow-xs select-none border relative before:content-[''] before:absolute before:-inset-1.5 before:min-w-[44px] before:min-h-[44px] before:pointer-events-auto ${colorClasses} ${
        isPressing ? 'scale-95 brightness-110 shadow-md' : ''
      }`}
    >
      {ball === '0' ? '0' : ball}
    </motion.button>
  );
}
