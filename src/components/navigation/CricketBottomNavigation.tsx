'use client';

/**
 * Floating bottom navigation — adaptive glass pill revision (2026-12-13,
 * TAIMUR-approved from preview):
 *  - floating pill bar, radius 30px, mint-white canvas tint, soft elevation
 *  - active tab: translucent brand-emerald glass box that adaptively wraps
 *    BOTH the icon and the label below it (width follows the label length,
 *    capped at the cell), top inner highlight, soft border
 *  - the box glides between tabs with a framer-motion spring
 *    (stiffness 380, damping 28) via a shared layoutId
 *  - size contrast: selected icon/label larger, unselected smaller + muted
 *  - no indicator bar under the label (removed at TAIMUR's direction —
 *    glass box + size + colour already mark the active tab)
 *  - press scale 0.95, labels weight 600 active / 500 inactive, no
 *    letter-spacing (Bengali conjuncts must never be tracked)
 * Behaviour contract unchanged: routes, active detection, optimistic index,
 * swipe-to-switch, haptics, safe-area, dark mode, custom cricket icons,
 * aria-current.
 */

import React, { useMemo, useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { motion, useReducedMotion } from 'framer-motion';
import { HapticFeedbackService } from '@/infrastructure/haptics/HapticFeedbackService';
import { useKeyboardOpen } from '@/hooks/useKeyboardOpen';
import { signalTabNavigation } from '@/lib/navigation-direction';
import {
  CricketHomeIcon,
  CricketNewMatchIcon,
  CricketMatchesIcon,
  CricketTournamentIcon,
  CricketTeamsIcon,
} from './CricketNavIcons';

export interface CricketBottomNavigationProps {
  pathname: string;
  language?: string;
  t: (key: string, fallback?: string) => string;
}

const PILL_SPRING = { type: 'spring', stiffness: 380, damping: 28 } as const;

export function CricketBottomNavigation({ pathname, language = 'en', t }: CricketBottomNavigationProps) {
  const shouldReduceMotion = useReducedMotion();
  // Keyboard open: slide the nav away instead of letting it ride up
  // above the keyboard (resizes-content viewport, TAIMUR 2026-12-15).
  const keyboardOpen = useKeyboardOpen();
  const safePath = pathname || '';

  let router: { push: (url: string) => void };
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    router = useRouter();
  } catch {
    router = {
      push: (url: string) => {
        if (typeof window !== 'undefined') window.location.href = url;
      },
    };
  }

  const navItems = useMemo(() => {
    const tournamentLabel = language === 'en' ? 'Tournament' : (t('tournaments') || 'Tournament');
    return [
      {
        id: 'home',
        href: '/',
        label: t('home') || 'Home',
        icon: CricketHomeIcon,
        isActive: safePath === '/',
      },
      {
        id: 'new_match',
        href: '/matches/new',
        label: t('new_match') || 'New Match',
        icon: CricketNewMatchIcon,
        isActive:
          safePath === '/matches/new' ||
          safePath.startsWith('/matches/new/') ||
          safePath === '/matches/opening-players',
      },
      {
        id: 'matches',
        href: '/matches/history',
        label: t('matches') || 'Matches',
        icon: CricketMatchesIcon,
        isActive:
          safePath === '/matches/history' ||
          safePath.startsWith('/matches/history/') ||
          (safePath.startsWith('/matches') &&
            !safePath.startsWith('/matches/new') &&
            !safePath.startsWith('/matches/opening-players') &&
            !safePath.startsWith('/matches/score/')),
      },
      {
        id: 'tournaments',
        href: '/tournaments',
        label: tournamentLabel,
        icon: CricketTournamentIcon,
        isActive: safePath === '/tournaments' || safePath.startsWith('/tournaments/'),
      },
      {
        id: 'teams',
        href: '/teams',
        label: t('teams') || 'Teams',
        icon: CricketTeamsIcon,
        isActive: safePath === '/teams' || safePath.startsWith('/teams/'),
      },
    ];
  }, [safePath, language, t]);

  const activeIndex = navItems.findIndex((item) => item.isActive);

  // Optimistic tracking for instantaneous visual feedback upon tap and swipe
  const [optimisticIndex, setOptimisticIndex] = useState<number | null>(null);

  useEffect(() => {
    setOptimisticIndex(null);
  }, [pathname]);

  const effectiveIndex = optimisticIndex !== null ? optimisticIndex : activeIndex;

  // Swipe gesture detection on navbar itself
  const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null);

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return;
    touchStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
      time: Date.now(),
    };
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (!touchStartRef.current || e.changedTouches.length !== 1) return;
    const start = touchStartRef.current;
    touchStartRef.current = null;

    const endX = e.changedTouches[0].clientX;
    const endY = e.changedTouches[0].clientY;
    const deltaX = endX - start.x;
    const deltaY = endY - start.y;
    const elapsed = Math.max(1, Date.now() - start.time);

    // Swipe threshold on navbar: >= 35px horizontal, predominantly horizontal, < 400ms
    if (Math.abs(deltaX) >= 35 && Math.abs(deltaX) > Math.abs(deltaY) * 1.5 && elapsed < 400) {
      if (deltaX < 0 && activeIndex < navItems.length - 1 && activeIndex !== -1) {
        // Swiped left -> next tab
        const nextIndex = activeIndex + 1;
        setOptimisticIndex(nextIndex);
        HapticFeedbackService.light();
        signalTabNavigation(nextIndex - activeIndex);
        router.push(navItems[nextIndex].href);
      } else if (deltaX > 0 && activeIndex > 0) {
        // Swiped right -> prev tab
        const prevIndex = activeIndex - 1;
        setOptimisticIndex(prevIndex);
        HapticFeedbackService.light();
        signalTabNavigation(prevIndex - activeIndex);
        router.push(navItems[prevIndex].href);
      }
    }
  };

  return (
    <nav
      aria-label={t('nav_cricket_navigation', 'Cricket Navigation')}
      aria-hidden={keyboardOpen || undefined}
      className={`md:hidden fixed bottom-[max(0.35rem,calc(env(safe-area-inset-bottom,0px)*0.65+0.125rem))] left-0 right-0 z-40 pointer-events-none flex justify-center px-2.5 sm:px-4 transition-[transform,opacity,visibility] duration-300 ease-out motion-reduce:transition-none ${
        keyboardOpen ? 'translate-y-[140%] opacity-0 invisible' : 'translate-y-0 opacity-100 visible'
      }`}
    >
      <div
        className={`liquid-glass-nav relative w-full max-w-[430px] sm:max-w-[460px] rounded-[30px] sm:rounded-[32px] p-1.5 sm:p-2 transition-[background-color,border-color] duration-200 overflow-hidden ${
          keyboardOpen ? 'pointer-events-none' : 'pointer-events-auto'
        }`}
      >
        {/* Liquid glass top specular reflection sheen */}
        <div
          className="absolute top-0 inset-x-3 h-[42%] rounded-t-[28px] sm:rounded-t-[30px] bg-gradient-to-b from-white/60 via-white/15 to-transparent dark:from-white/14 dark:via-white/3 dark:to-transparent pointer-events-none"
          aria-hidden="true"
        />

        <div
          className="grid grid-cols-5 items-center relative z-10"
          role="menubar"
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          {navItems.map((item, index) => {
            const Icon = item.icon;
            const isActive = item.isActive;
            const isEffectivelyActive = effectiveIndex === index;

            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => {
                  if (effectiveIndex !== index) {
                    if (activeIndex !== -1 && index !== activeIndex) {
                      signalTabNavigation(index - activeIndex);
                    }
                    setOptimisticIndex(index);
                    HapticFeedbackService.light();
                  }
                }}
                role="menuitem"
                aria-current={isActive ? 'page' : undefined}
                aria-label={item.label}
                className="group relative flex items-center justify-center min-h-[54px] sm:min-h-[58px] rounded-[22px] transition-[transform,opacity] duration-200 ease-out active:scale-[0.95] select-none motion-reduce:transition-none motion-reduce:transform-none focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500/50 bg-transparent hover:bg-white/30 dark:hover:bg-slate-800/30 border border-transparent"
              >
                {/* Adaptive content box: width follows the label, so the
                    active glass pill always wraps icon + label together */}
                <div className="relative flex flex-col items-center px-2 py-0.5 max-w-full">
                  {isEffectivelyActive && (
                    <motion.div
                      layoutId="cricket-nav-active-pill"
                      transition={shouldReduceMotion ? { duration: 0 } : PILL_SPRING}
                      className="absolute inset-0 rounded-[22px] bg-brand-500/[0.14] dark:bg-brand-500/[0.16] border border-brand-500/30 dark:border-brand-500/40 shadow-[0_4px_14px_rgba(16,185,129,0.16),inset_0_1.5px_1px_rgba(255,255,255,0.95)] dark:shadow-[0_4px_14px_rgba(16,185,129,0.25),inset_0_1.5px_1px_rgba(255,255,255,0.16)] pointer-events-none"
                      aria-hidden="true"
                    />
                  )}

                  {/* Icon disc — selected larger, unselected smaller */}
                  <div
                    className={`relative z-10 w-9 h-9 sm:w-[38px] sm:h-[38px] flex items-center justify-center shrink-0 transition-[transform,background-color] duration-200 ease-[cubic-bezier(0.34,1.4,0.64,1)] motion-reduce:transition-none ${
                      isEffectivelyActive
                        ? 'scale-[1.18]'
                        : 'scale-90 rounded-full bg-slate-100/80 dark:bg-slate-800/70 group-hover:bg-white/80 dark:group-hover:bg-slate-700/70 shadow-[inset_0_1px_1px_rgba(255,255,255,0.6)] dark:shadow-[inset_0_1px_1px_rgba(255,255,255,0.08)]'
                    }`}
                  >
                    <Icon
                      isActive={isEffectivelyActive}
                      size={28}
                      className={isEffectivelyActive ? 'w-7 h-7 sm:w-[30px] sm:h-[30px]' : 'w-[26px] h-[26px] sm:w-7 sm:h-7'}
                    />
                  </div>

                  {/* Label — inside the glass box when selected */}
                  <span
                    className={`relative z-10 text-xs sm:text-sm leading-tight text-center whitespace-nowrap px-0.5 mt-0.5 transition-[transform,opacity,color] duration-200 ease-[cubic-bezier(0.34,1.4,0.64,1)] motion-reduce:transition-none ${
                      isEffectivelyActive
                        ? 'scale-110 font-semibold text-brand-600 dark:text-emerald-400'
                        : 'scale-[0.94] opacity-75 font-medium text-[var(--muted-foreground)] group-hover:text-[var(--foreground)]'
                    }`}
                  >
                    {item.label}
                  </span>
                </div>
              </Link>
            );
          })}
        </div>
      </div>
    </nav>
  );
}
