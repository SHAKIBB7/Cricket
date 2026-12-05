'use client';

import React, { useEffect, useRef, useMemo } from 'react';
import { useLanguage } from '@/context/LanguageContext';
import { useReducedMotion } from 'framer-motion';
import type { AnimationItem } from 'lottie-web';
import { BROADCAST_GREEN } from '@/lib/theme/palette-constants';
interface StrikerLottieAnimationProps {
  /** Accent color to tint the striker batsman (defaults to BROADCAST_GREEN) */
  accentColor?: string;
  className?: string;
}

/**
 * Normalizes hex string into RGB values in [0, 1] range
 */
function parseHexToRgb(hexColor: string): [number, number, number] {
  let hex = hexColor.replace('#', '').trim();
  if (hex.length === 3) {
    hex = hex.split('').map((c) => c + c).join('');
  }
  const num = parseInt(hex, 16);
  if (isNaN(num)) return [0.204, 0.78, 0.349]; // default BROADCAST_GREEN
  return [
    ((num >> 16) & 255) / 255,
    ((num >> 8) & 255) / 255,
    (num & 255) / 255,
  ];
}

const strikerColorCache = new Map<string, any>();

/**
 * Tints blue jersey/cap shape elements in cricket.json to the team's accent color
 * while preserving natural cricket bat wood, ball red, and white trail strokes.
 */
function customizeAnimationColors(data: any, accentColor: string): any {
  if (!data) return data;
  const cacheKey = accentColor.toLowerCase();
  if (strikerColorCache.has(cacheKey)) {
    return strikerColorCache.get(cacheKey);
  }
  try {
    const cloned = JSON.parse(JSON.stringify(data));
    const [pr, pg, pb] = parseHexToRgb(accentColor);

    function walk(node: any) {
      if (!node || typeof node !== 'object') return;
      if (
        (node.ty === 'fl' || node.ty === 'st') &&
        node.c &&
        Array.isArray(node.c.k)
      ) {
        const [r, g, b, a] = node.c.k;
        // Detect player jersey / accents (blue shades where b > r and b > 0.55)
        if (typeof r === 'number' && typeof b === 'number' && b > r && b > 0.55) {
          const lum = (r + g + b) / 3;
          const factor = Math.max(0.65, Math.min(1.35, lum / 0.65));
          node.c.k = [
            Math.min(1, Math.max(0, pr * factor)),
            Math.min(1, Math.max(0, pg * factor)),
            Math.min(1, Math.max(0, pb * factor)),
            typeof a === 'number' ? a : 1,
          ];
        }
      }
      for (const key of Object.keys(node)) {
        walk(node[key]);
      }
    }

    walk(cloned);
    strikerColorCache.set(cacheKey, cloned);
    return cloned;
  } catch {
    return data;
  }
}

/**
 * StrikerLottieAnimation
 *
 * Lightweight Lottie player for the active striker batsman.
 * Features:
 * - Dynamic color synchronization with Team Accent / Stadium Green (BROADCAST_GREEN)
 * - Static CSS drop-shadow glow (the previous framer-motion `filter`
 *   keyframe loop re-rastered every frame on the hottest screen in the
 *   app — navjank audit H2; a static drop-shadow is visually equivalent)
 * - Canvas renderer, paused while the document is hidden, and rendered
 *   as a static first frame when the user prefers reduced motion
 * - Strictly isolated to active striker; zero memory leaks or unmount leaks
 * - SSR & Vitest safe with dynamic lottie-web loading and cleanup
 */
export const StrikerLottieAnimation = React.memo(
  function StrikerLottieAnimation({
    accentColor = BROADCAST_GREEN,
    className = '',
  }: StrikerLottieAnimationProps) {
    const { t } = useLanguage();
    const containerRef = useRef<HTMLDivElement | null>(null);
    const shouldReduceMotion = useReducedMotion();

    useEffect(() => {
      const container = containerRef.current;
      let animItem: AnimationItem | null = null;
      let isMounted = true;
      let idleId: any = null;

      // Pause the loop while the tab/app is backgrounded; resume on
      // return unless the user prefers reduced motion (static frame).
      const handleVisibilityChange = () => {
        if (!animItem) return;
        if (document.hidden) {
          animItem.pause();
        } else if (!shouldReduceMotion) {
          animItem.play();
        }
      };

      const initLottie = () => {
        // Dynamically load lottie-web & cricket animation JSON on client only
        Promise.all([
          import('lottie-web'),
          import('../../../animations/cricket.json'),
        ])
          .then(([lottieModule, cricketJsonModule]) => {
            if (!isMounted || !container) return;
            const lottie = lottieModule.default || lottieModule;
            const rawData = cricketJsonModule.default || cricketJsonModule;
            const animationData = customizeAnimationColors(rawData, accentColor);

            // Clear any previous child nodes to prevent duplicate instances
            container.innerHTML = '';

            animItem = lottie.loadAnimation({
              container,
              renderer: 'canvas',
              loop: true,
              autoplay: !shouldReduceMotion,
              animationData,
              rendererSettings: {
                preserveAspectRatio: 'xMidYMid meet',
                progressiveLoad: true,
                    },
            });

            if (shouldReduceMotion) {
              // Reduced motion: hold a static first frame — the striker
              // indicator stays visible but nothing animates.
              animItem.goToAndStop(0, true);
            } else if (document.hidden) {
              animItem.pause();
            }

            document.addEventListener('visibilitychange', handleVisibilityChange);
          })
          .catch((err) => {
            console.warn('[StrikerLottieAnimation] Failed to initialize lottie-web:', err);
          });
      };

      // Defer Lottie execution to idle time to avoid blocking initial paint / LCP
      if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
        idleId = window.requestIdleCallback(initLottie, { timeout: 150 });
      } else {
        idleId = setTimeout(initLottie, 50);
      }

      return () => {
        isMounted = false;
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        if (idleId) {
          if (typeof window !== 'undefined' && 'cancelIdleCallback' in window) {
            window.cancelIdleCallback(idleId);
          } else {
            clearTimeout(idleId);
          }
        }
        if (animItem) {
          animItem.destroy();
          animItem = null;
        }
        if (container) {
          container.innerHTML = '';
        }
      };
    }, [accentColor, shouldReduceMotion]);

    return (
      <div
        className={`relative inline-flex items-center justify-center shrink-0 w-5 h-5 sm:w-6 sm:h-6 md:w-7 md:h-7 select-none pointer-events-none ${className}`}
        style={{ filter: `drop-shadow(0 0 3px ${accentColor}70)` }}
        role="img"
        aria-label={t('anim_striker', 'Active Striker Animation')}
        title={t('anim_striker_title', 'Active Striker Indicator')}
      >
        <div
          ref={containerRef}
          className="w-full h-full flex items-center justify-center overflow-hidden"
        />
      </div>
    );
  }
);
