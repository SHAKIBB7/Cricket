'use client';

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  User,
  Sun,
  Moon,
} from 'lucide-react';
import { useScoringView } from '@/context/ScoringViewContext';
import { useLanguage } from '@/context/LanguageContext';
import { SyncIndicator } from '@/components/common/SyncIndicator';
import { PageTransition } from '@/components/layout/PageTransition';
import { useEngineNavigationLabel } from '@/domain/cricket/match-engine/engine-metadata';
import { CricketBottomNavigation, CricketDesktopNavigation } from '@/components/navigation';
import { HapticFeedbackService } from '@/infrastructure/haptics/HapticFeedbackService';
import { PRIMARY_TABS, signalTabNavigation } from '@/lib/navigation-direction';
import { isEmbeddedWebView } from '@/lib/platform';

export const PRIMARY_NAV_ROUTES = [
  '/',
  '/matches',
  '/matches/new',
  '/matches/history',
  '/tournaments',
  '/teams',
] as const;

export function shouldShowBottomNavigation(pathname: string | null): boolean {
  const currentPath = pathname || (typeof window !== 'undefined' ? window.location.pathname : null);
  if (!currentPath) return false;
  const cleanPath = currentPath.length > 1 && currentPath.endsWith('/') ? currentPath.slice(0, -1) : currentPath;
  return (PRIMARY_NAV_ROUTES as readonly string[]).includes(cleanPath);
}

// L-4: PRIMARY_TABS lives in navigation-direction.ts (single
// source, imported above) so swipe deltas and transition deltas
// can never drift apart.

export function Navigation({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const engineNavLabel = useEngineNavigationLabel();
  const { activeView, toggleView } = useScoringView();
  const { language, t } = useLanguage();
  const [isDark, setIsDark] = useState(false);
  const [currentTheme, setCurrentTheme] = useState<'light' | 'dark' | 'sunlight'>('light');

  const isBottomNavVisible = shouldShowBottomNavigation(pathname);

  useEffect(() => {
    // Native-shell marker (Capacitor): globals.css keys extra bottom-nav
    // clearance off this attribute. Android WebView reports
    // env(safe-area-inset-bottom) as 0, so the iOS-tuned offsets alone let
    // the floating pill sit low and page text slide underneath it
    // (overlap reported on device by TAIMUR, 2026-11-25). Post-mount
    // only — the first render stays shell-agnostic (hydration-safe).
    if (isEmbeddedWebView()) {
      document.documentElement.dataset.nativeShell = 'true';
    }
  }, []);

  useEffect(() => {
    // Theme check - synchronizes React state without redundant DOM class mutations if already applied
    const saved = localStorage.getItem('theme');
    const isDarkTarget = saved === 'dark' || (!saved && window.matchMedia('(prefers-color-scheme: dark)').matches);
    const isSunlightTarget = saved === 'sunlight';

    if (isSunlightTarget) {
      if (!document.documentElement.classList.contains('sunlight')) {
        document.documentElement.classList.remove('dark');
        document.documentElement.classList.add('sunlight');
      }
      setCurrentTheme('sunlight');
      setIsDark(false);
    } else if (isDarkTarget) {
      if (!document.documentElement.classList.contains('dark')) {
        document.documentElement.classList.remove('sunlight');
        document.documentElement.classList.add('dark');
      }
      setCurrentTheme('dark');
      setIsDark(true);
    } else {
      if (document.documentElement.classList.contains('dark') || document.documentElement.classList.contains('sunlight')) {
        document.documentElement.classList.remove('dark', 'sunlight');
      }
      setCurrentTheme('light');
      setIsDark(false);
    }
  }, []);

  const toggleTheme = () => {
    if (currentTheme === 'light') {
      document.documentElement.classList.remove('sunlight');
      document.documentElement.classList.add('dark');
      localStorage.setItem('theme', 'dark');
      setCurrentTheme('dark');
      setIsDark(true);
    } else if (currentTheme === 'dark') {
      document.documentElement.classList.remove('dark');
      document.documentElement.classList.add('sunlight');
      localStorage.setItem('theme', 'sunlight');
      setCurrentTheme('sunlight');
      setIsDark(false);
    } else {
      document.documentElement.classList.remove('dark', 'sunlight');
      localStorage.setItem('theme', 'light');
      setCurrentTheme('light');
      setIsDark(false);
    }
  };

  const isScoringScreen = pathname.startsWith('/matches/score/');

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

  // Desktop scroll management: on md+ screens <main> is the scroll
  // container, and Next.js only restores window scroll — so the
  // shell owns it. Scroll positions are captured continuously per
  // pathname; on a pathname change a visit-history stack decides
  // whether this was a back navigation (destination is the entry
  // under the path just left -> restore its saved scrollTop) or a
  // forward one (-> top). Mobile uses window scroll and is left to
  // Next's defaults; scrolling <main> there is a no-op anyway.
  const mainRef = useRef<HTMLElement | null>(null);
  const scrollTopByPathRef = useRef<Map<string, number>>(new Map());
  const visitHistoryRef = useRef<string[]>([]);
  const lastPathnameRef = useRef<string>(pathname);
  const scrollRestoreTokenRef = useRef(0);
  const scrollRestoreTargetRef = useRef<{ path: string; target: number; until: number } | null>(null);
  const lastNavAtRef = useRef(0);
  // Stamp the navigation time during RENDER (before the DOM
  // swap fires its clamp scroll events), so the scroll-capture
  // guard in handleMainScroll can recognise swap noise. The
  // effect below re-stamps it post-commit as well.
  const renderedPathRef = useRef(pathname);
  if (renderedPathRef.current !== pathname) {
    renderedPathRef.current = pathname;
    lastNavAtRef.current = performance.now();
  }
  const currentPathnameRef = useRef<string>(pathname);

  const handleMainScroll = () => {
    const main = mainRef.current;
    if (!main) return;
    const path = currentPathnameRef.current;
    const value = main.scrollTop;
    const saved = scrollTopByPathRef.current.get(path) ?? 0;
    const sinceNav = performance.now() - lastNavAtRef.current;
    // During a navigation the content swap clamps <main>'s scroll
    // and fires scroll events still keyed to the path being left;
    // recording that clamp would erase the position a later back
    // navigation should restore. The clamp lands on the ENTERING
    // page's max scroll — often a small positive number (the
    // skeleton's max), not necessarily 0 — so the guard is: any
    // DECREASE recorded for the outgoing path within 600ms of the
    // navigation stamp is swap noise, not a user scroll.
    if (path !== renderedPathRef.current && sinceNav < 600 && value < saved) {
      return;
    }
    if (value === 0 && saved > 0 && sinceNav < 500) {
      return;
    }
    // While a back-restore loop is still working toward its
    // target, its own clamped attempts fire scroll events too;
    // don't let them overwrite the saved position with the
    // skeleton's max scroll.
    const restore = scrollRestoreTargetRef.current;
    if (
      restore &&
      restore.path === path &&
      value < restore.target &&
      performance.now() < restore.until
    ) {
      return;
    }
    scrollTopByPathRef.current.set(path, value);
  };

  useEffect(() => {
    lastNavAtRef.current = performance.now();
    const previousPathname = lastPathnameRef.current;
    if (previousPathname === pathname) {
      // Initial mount: seed the visit history, never scroll.
      if (visitHistoryRef.current.length === 0) {
        visitHistoryRef.current.push(pathname);
      }
      return;
    }

    const history = visitHistoryRef.current;
    const isBackNavigation =
      history.length >= 2 &&
      history[history.length - 1] === previousPathname &&
      history[history.length - 2] === pathname;

    if (isBackNavigation) {
      history.pop();
    } else {
      history.push(pathname);
      if (history.length > 50) history.shift();
    }

    lastPathnameRef.current = pathname;
    currentPathnameRef.current = pathname;

    const main = mainRef.current;
    if (main) {
      const target = isBackNavigation
        ? (scrollTopByPathRef.current.get(pathname) ?? 0)
        : 0;
      main.scrollTo({ top: target, behavior: 'auto' });
      // The destination page may still be at skeleton height when
      // this effect runs, which clamps the restore to the skeleton's
      // max scroll. Re-apply over the next frames until the real
      // content makes the target reachable (or the user scrolls).
      // The window is 3000ms: content that lands via a deferred
      // (startTransition) commit — e.g. the archive's incremental
      // first render — can arrive after the old 900ms cap.
      if (target > 0 && main.scrollTop < target - 2) {
        scrollRestoreTargetRef.current = { path: pathname, target, until: performance.now() + 3000 };
        const token = ++scrollRestoreTokenRef.current;
        const startedAt = performance.now();
        const cancel = () => {
          scrollRestoreTokenRef.current++;
          main.removeEventListener('wheel', cancel);
          main.removeEventListener('touchstart', cancel);
        };
        main.addEventListener('wheel', cancel, { passive: true });
        main.addEventListener('touchstart', cancel, { passive: true });
        const tick = () => {
          if (scrollRestoreTokenRef.current !== token) return;
          main.scrollTo({ top: target, behavior: 'auto' });
          if (main.scrollTop >= target - 2 || performance.now() - startedAt > 3000) {
            main.removeEventListener('wheel', cancel);
            main.removeEventListener('touchstart', cancel);
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }
    }
  }, [pathname]);

  // Swipe gesture handling between primary tabs on mobile
  const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null);

  const handlePageTouchStart = (e: React.TouchEvent) => {
    if (isScoringScreen || e.touches.length !== 1) return;
    if (!(PRIMARY_TABS as readonly string[]).includes(pathname ?? '')) return;

    const target = e.target as HTMLElement | null;
    if (target) {
      const tagName = target.tagName.toLowerCase();
      if (['input', 'textarea', 'select', 'button', 'canvas'].includes(tagName)) return;
      if (target.closest('[role="dialog"], [role="menu"], input, textarea, select, button, [data-no-swipe]')) return;
      // Jank fix M-4: a single closest() class check replaces the
      // old ancestor walk, which called getComputedStyle on every
      // element up the tree — a forced style recalculation on
      // EVERY touchstart, exactly at gesture start. The scroll
      // containers in this app all carry the overflow-x utilities,
      // and the scrollWidth check keeps non-overflowing matches
      // swipeable, matching the old behaviour.
      const scroller = target.closest<HTMLElement>('.overflow-x-auto, .overflow-x-scroll');
      if (scroller && scroller.scrollWidth > scroller.clientWidth) {
        return;
      }
    }

    touchStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
      time: Date.now(),
    };
  };

  const handlePageTouchEnd = (e: React.TouchEvent) => {
    if (!touchStartRef.current || isScoringScreen) return;
    const start = touchStartRef.current;
    touchStartRef.current = null;

    if (e.changedTouches.length !== 1) return;
    const endX = e.changedTouches[0].clientX;
    const endY = e.changedTouches[0].clientY;
    const deltaX = endX - start.x;
    const deltaY = endY - start.y;
    const elapsed = Math.max(1, Date.now() - start.time);

    // Strict horizontal swipe criteria:
    // 1. Min horizontal distance >= 60px
    // 2. Strict horizontal dominance (|deltaX| >= 2.2 * |deltaY|) to prevent accidental triggers during vertical scroll
    // 3. Quick swipe gesture (elapsed <= 450ms)
    // 4. Sufficient velocity (> 0.2 px/ms)
    if (
      Math.abs(deltaX) >= 60 &&
      Math.abs(deltaX) >= Math.abs(deltaY) * 2.2 &&
      elapsed <= 450 &&
      Math.abs(deltaX) / elapsed >= 0.2
    ) {
      const currentIndex = (PRIMARY_TABS as readonly string[]).indexOf(pathname ?? '');
      if (currentIndex === -1) return;

      if (deltaX < 0 && currentIndex < PRIMARY_TABS.length - 1) {
        // Swiped left -> next tab
        HapticFeedbackService.light();
        signalTabNavigation(1);
        router.push(PRIMARY_TABS[currentIndex + 1]);
      } else if (deltaX > 0 && currentIndex > 0) {
        // Swiped right -> prev tab
        HapticFeedbackService.light();
        signalTabNavigation(-1);
        router.push(PRIMARY_TABS[currentIndex - 1]);
      }
    }
  };

  return (
    <div className="flex flex-col md:flex-row flex-nowrap w-full min-h-screen min-h-[100dvh] md:h-screen md:overflow-hidden bg-[var(--background)] text-[var(--foreground)]">
      {/* Desktop Sidebar Navigation */}
      <aside className="hidden md:flex flex-col border-r border-[var(--border)] bg-[var(--card)] shrink-0 w-72 lg:w-80 xl:w-[340px] h-full overflow-y-auto p-3.5 lg:p-4 short:py-2.5 shadow-xs">
        {/* Brand */}
        <Link href="/" className="flex items-center hover:opacity-90 transition-opacity gap-2.5 px-2.5 py-2 mb-3.5 short:mb-2 rounded-xl hover:bg-muted/50">
          <div className="bg-slate-900 border border-emerald-500/30 flex items-center justify-center shadow-md shadow-emerald-500/20 overflow-hidden rounded-xl w-9 h-9 p-1 shrink-0">
            <img src="/assets/icon/cricket.png" alt="" aria-hidden="true" className="object-contain w-full h-full" width={36} height={36} decoding="async" />
          </div>
          <div className="min-w-0">
            <h1 className="font-extrabold tracking-tight bg-gradient-to-r from-emerald-600 to-green-500 bg-clip-text text-card-title truncate">
              Cricket Scorer Pro
            </h1>
            <p className="font-medium text-caption truncate text-[var(--muted-foreground)]">{engineNavLabel}</p>
          </div>
        </Link>

        {/* Desktop Cricket Navigation & Enterprise Tools & Accounts Panel */}
        <nav className="flex-1 flex flex-col min-h-0" aria-label={t('nav_desktop_label', 'Desktop Navigation')}>
          <CricketDesktopNavigation
            pathname={pathname}
            isScoringScreen={isScoringScreen}
            activeView={activeView}
            toggleView={toggleView}
            language={language}
            t={t}
            currentTheme={currentTheme}
            toggleTheme={toggleTheme}
          />
        </nav>
      </aside>

      {/* Main Content Area */}
      <main ref={mainRef} onScroll={handleMainScroll} className={`flex-1 flex flex-col min-w-0 ${isScoringScreen ? 'h-full overflow-y-auto overflow-x-hidden pb-0' : 'min-h-0 md:h-full md:overflow-y-auto md:overflow-x-hidden pb-[calc(5rem+env(safe-area-inset-bottom,0px))] md:pb-0'}`}>
        {/* Top Header Navigation (Cricket Scorer Pro → SCOREBOARD → • → Theme) */}
        <header className={`${isScoringScreen ? 'flex' : 'flex md:hidden'} items-center justify-between border-b border-[var(--border)] bg-[var(--card)] sticky top-0 z-30 shadow-elev1 px-3 sm:px-4 py-2 pt-[max(0.5rem,env(safe-area-inset-top,0px))] min-h-btn shrink-0`}>
          <Link href="/" className="flex items-center shrink gap-2 min-w-0" title={t('home', 'Home')}>
            <div className="bg-slate-900 border border-emerald-500/30 flex items-center justify-center overflow-hidden shrink-0 shadow-xs rounded-md p-0.5 w-6 h-6">
              <img src="/assets/icon/cricket.png" alt="" aria-hidden="true" className="object-contain w-full h-full" width={24} height={24} decoding="async" />
            </div>
            <span className="font-extrabold tracking-tight bg-gradient-to-r from-emerald-600 to-green-500 bg-clip-text text-body-small whitespace-nowrap">
              Cricket Scorer Pro
            </span>
          </Link>

          <div className="flex items-center shrink-0 gap-1.5 sm:gap-2">
            {isScoringScreen && (
              <button
                type="button"
                onClick={() => toggleView('scoreboard')}
                className={`text-caption font-bold px-3 py-1.5 sm:py-2 rounded-xl transition-all active:scale-95 min-h-[40px] sm:min-h-[44px] flex items-center justify-center cursor-pointer ${
                  activeView === 'scoreboard'
                    ? 'bg-[var(--primary)] text-[var(--primary-foreground)] shadow-xs font-black'
                    : 'bg-[var(--muted)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--border)]'
                }`}
                title={t('nav_toggle_scoreboard', 'Toggle Scoreboard')}
              >
                {language === 'bn' ? t('scoreboard') : 'SCOREBOARD'}
              </button>
            )}
            <span className="rounded-full">
              <SyncIndicator variant="compact" />
            </span>
            <button
              onClick={toggleTheme}
              suppressHydrationWarning
              className="bg-[var(--muted)] hover:text-[var(--foreground)] transition-all active:scale-95 duration-150 p-2 sm:p-2.5 rounded-xl text-[var(--muted-foreground)] min-w-[40px] sm:min-w-[44px] min-h-[40px] sm:min-h-[44px] flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 relative before:content-[''] before:absolute before:-inset-1 before:min-w-[44px] before:min-h-[44px]"
              aria-label={t('nav_toggle_theme', 'Toggle theme')}
              title={
                currentTheme === 'sunlight'
                  ? 'Switch to Light Mode'
                  : isDark
                  ? 'Switch to Sunlight High-Contrast Mode'
                  : 'Switch to Dark Mode'
              }
            >
              {currentTheme === 'sunlight' ? (
                <Sun className="w-4 h-4 text-amber-500 stroke-[2] transition-transform duration-200" />
              ) : isDark ? (
                <Sun className="w-4 h-4 text-amber-400 stroke-[2] transition-transform duration-200" />
              ) : (
                <Moon className="w-4 h-4 text-[var(--foreground)] stroke-[2] transition-transform duration-200" />
              )}
            </button>
            <Link
              href="/profile"
              className="bg-[var(--muted)] hover:text-[var(--foreground)] transition-all active:scale-95 duration-150 p-2 sm:p-2.5 rounded-xl text-[var(--muted-foreground)] min-w-[40px] sm:min-w-[44px] min-h-[40px] sm:min-h-[44px] flex items-center justify-center cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 relative before:content-[''] before:absolute before:-inset-1 before:min-w-[44px] before:min-h-[44px]"
              aria-label={t('nav_profile_sync_label', 'Profile and Sync')}
              title={t('nav_profile_sync_title', 'Profile & Sync')}
            >
              <User className="w-4 h-4 stroke-[2] transition-transform duration-150" />
            </Link>
          </div>
        </header>

        {/* Content Container — `relative` (jank fix H-1) so the
            PageTransition popLayout layer anchors here. */}
        <div
          onTouchStart={handlePageTouchStart}
          onTouchEnd={handlePageTouchEnd}
          className={`relative flex-1 ${isScoringScreen ? 'p-1.5 sm:p-2.5 md:p-3 lg:p-4 xl:p-5' : 'p-2 sm:p-3 md:p-4 lg:p-6 short:py-3 pb-safe'} ${isScoringScreen ? 'max-w-[1700px]' : 'max-w-7xl'} mx-auto w-full min-w-0 flex flex-col`}
        >
          <PageTransition>{children}</PageTransition>
        </div>
      </main>

      {/* Mobile Bottom Navigation Bar: strictly restricted to primary navigation routes */}
      {isBottomNavVisible && (
        <CricketBottomNavigation pathname={pathname || ''} language={language} t={t} />
      )}
    </div>
  );
}
