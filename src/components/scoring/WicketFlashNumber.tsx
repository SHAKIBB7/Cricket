'use client';

import React, { useEffect, useRef } from 'react';
import { motion, useAnimationControls, useReducedMotion } from 'framer-motion';
import { MotionNumber } from '@/components/common/MotionNumber';
import { WICKET_FLASH_COLORS } from '@/lib/theme/palette-constants';

export const WICKET_FLASH_DURATION_SECONDS = 0.6;

/**
 * A wicket flash is deliberately direction-aware: the first render is
 * not a fall, and undo/corrections (a decrease) must stay quiet.
 */
export function shouldFlashWicket(
  previousWickets: number | null,
  currentWickets: number,
): boolean {
  return previousWickets !== null && currentWickets > previousWickets;
}

interface WicketFlashNumberProps {
  value: number;
  className?: string;
  testId?: string;
}

/**
 * Permanent red wicket count with an in-place pulse when the count
 * rises. MotionNumber still owns the digit roll; this wrapper only
 * animates colour/scale on the existing digit, so it adds no digit
 * tracks, popup, or layout movement to the scorer's device.
 */
export function WicketFlashNumber({
  value,
  className = '',
  testId,
}: WicketFlashNumberProps) {
  const controls = useAnimationControls();
  const shouldReduceMotion = useReducedMotion();
  const previousWicketsRef = useRef<number | null>(null);

  useEffect(() => {
    const previousWickets = previousWicketsRef.current;
    previousWicketsRef.current = value;

    if (shouldReduceMotion || !shouldFlashWicket(previousWickets, value)) {
      return;
    }

    void controls.start({
      color: [WICKET_FLASH_COLORS.base, WICKET_FLASH_COLORS.peak, WICKET_FLASH_COLORS.base],
      scale: [1, 1.18, 1],
      textShadow: [
        `0 0 0 ${WICKET_FLASH_COLORS.shadowTransparent}`,
        `0 0 18px ${WICKET_FLASH_COLORS.shadowPeak}`,
        `0 0 0 ${WICKET_FLASH_COLORS.shadowTransparent}`,
      ],
      transition: {
        duration: WICKET_FLASH_DURATION_SECONDS,
        times: [0, 0.35, 1],
        ease: 'easeOut',
      },
    });
  }, [controls, shouldReduceMotion, value]);

  useEffect(() => () => controls.stop(), [controls]);

  return (
    <motion.span
      data-testid={testId}
      data-wicket-flash="increment-only"
      initial={false}
      animate={controls}
      className={`inline-block origin-center text-rose-400 ${className}`}
    >
      <MotionNumber value={value} />
    </motion.span>
  );
}
