'use client';

/**
 * TournamentDiscoveryPage — every public tournament in one
 * place (2026-12-14). Standalone route kept for shared links
 * and the Tournament Centre footer link; the list itself is
 * the shared PublicTournamentsList, which also renders inside
 * the Tournaments & Leagues screen's Public tab (TAIMUR
 * 2026-12-14: public browsing belongs with the existing
 * Tournaments option, not a separate Home box).
 */

import React from 'react';
import Link from 'next/link';
import { useLanguage } from '@/context/LanguageContext';
import { PublicTournamentsList } from '@/components/live/PublicTournamentsList';

export default function TournamentDiscoveryPage() {
  const { t } = useLanguage();

  return (
    <div className="mx-auto w-full max-w-xl pb-28">
      <div
        className="-mx-4 px-4 pb-6 pt-2"
        style={{ background: 'linear-gradient(180deg, var(--brand-925) 0%, var(--brand-900) 100%)' }}
      >
        <div className="flex items-center gap-2.5 py-1.5">
          <Link
            href="/"
            aria-label={t('live_back_home', 'Back to home')}
            className="flex-none text-2xl font-bold leading-none text-white"
          >
            ←
          </Link>
          <h1 className="min-w-0 flex-1 truncate text-xl font-bold text-white">
            {t('tc_discovery_title', 'Public Tournaments')}
          </h1>
        </div>
        <p className="pb-1 pl-[30px] text-sm font-medium text-live-sage">
          {t(
            'tc_discovery_subtitle',
            'Tournaments from scorers everywhere — tap to view, follow to pin on Home',
          )}
        </p>
      </div>

      <div className="relative z-10 -mx-4 -mt-[14px] min-h-[46vh] rounded-t-[18px] bg-[var(--card)] px-4 pb-8 pt-3 shadow-[0_-6px_18px_rgba(0,0,0,0.18)]">
        <PublicTournamentsList />
      </div>
    </div>
  );
}
