import React from 'react';
import { Bowler } from '@/domain/cricket/types';
import { economyRate, cleanPlayerName } from '@/domain/cricket/formatters';
import { motion, AnimatePresence } from 'framer-motion';
import { useLanguage } from '@/context/LanguageContext';
import { HOVER_TINTS } from '@/lib/theme/palette-constants';

interface ActiveBowlerTableProps {
  bowler?: Bowler | null;
  onSelectBowler?: (bowler: Bowler) => void;
  onOpenBowlerSelector?: () => void;
  maxOversLimit?: number;
}

const DEFAULT_BOWLER: Bowler = {
  id: 'placeholder',
  name: 'Select Player',
  ballsBowled: 0,
  maidens: 0,
  runs: 0,
  wickets: 0,
  overHistory: [],
};

export const ActiveBowlerTable = React.memo(function ActiveBowlerTable({
  bowler,
  onSelectBowler,
  onOpenBowlerSelector,
  maxOversLimit,
}: ActiveBowlerTableProps) {
  const { t } = useLanguage();
  const currentBowler = bowler || DEFAULT_BOWLER;
  const overs = currentBowler
    ? `${Math.floor(currentBowler.ballsBowled / 6)}.${currentBowler.ballsBowled % 6}`
    : '0.0';
  const maidens = currentBowler.maidens ?? 0;
  const runs = currentBowler.runs ?? 0;
  const wickets = currentBowler.wickets ?? 0;
  const econ = currentBowler
    ? economyRate(currentBowler.runs || 0, currentBowler.ballsBowled || 0).toFixed(2)
    : '0.00';

  const isQuotaReached =
    maxOversLimit !== undefined &&
    maxOversLimit > 0 &&
    Math.floor((currentBowler.ballsBowled || 0) / 6) >= maxOversLimit;

  return (
    <div className="w-full overflow-hidden select-none">
      <table className="w-full border-collapse table-fixed">
        <thead>
          <tr className="border-b border-[var(--border)] text-[var(--muted-foreground)] text-xs sm:text-sm md:text-sm">
            {/* BOWLER: receives highest width */}
            <th className="text-left font-bold tracking-wider uppercase py-1 sm:py-2 px-2 w-[43%] sm:w-[48%]">
              {t('awt_bowler_header', 'BOWLER')}
            </th>
            {/* O: Overs */}
            <th className="text-right font-semibold uppercase py-1 sm:py-2 px-1 sm:px-2 w-[11%] sm:w-[10%]">
              O
            </th>
            {/* M: Maidens */}
            <th className="text-right font-semibold uppercase py-1 sm:py-2 px-1 sm:px-2 w-[11%] sm:w-[10%]">
              M
            </th>
            {/* R: Runs Conceded */}
            <th className="text-right font-semibold uppercase py-1 sm:py-2 px-1 sm:px-2 w-[10%] sm:w-[9%]">
              R
            </th>
            {/* W: Wickets */}
            <th className="text-right font-semibold uppercase py-1 sm:py-2 px-1 sm:px-2 w-[10%] sm:w-[9%]">
              W
            </th>
            {/* ECO: Economy Rate */}
            <th className="text-right font-semibold uppercase py-1 sm:py-2 px-2 w-[15%] sm:w-[14%]">
              ECO
            </th>
          </tr>
        </thead>
        <tbody className="num-font">
          <AnimatePresence mode="popLayout" initial={false}>
            {currentBowler && (
              <motion.tr
                key={currentBowler.id || currentBowler.name || 'current_bowler'}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95 }}
                transition={{ type: 'spring', stiffness: 300, damping: 25 }}
                onClick={() => {
                  // Dead-click fix (2026-12-19): the placeholder
                  // 'Select Player' row opens the bowler selector;
                  // a real bowler keeps the profile.
                  if (!bowler || bowler.id === 'placeholder' || !bowler.name || bowler.name === 'Select Player') {
                    onOpenBowlerSelector?.();
                  } else if (onSelectBowler) {
                    onSelectBowler(bowler);
                  }
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    (e.currentTarget as HTMLElement).click();
                  }
                }}
                whileHover={{ scale: 1.01, backgroundColor: HOVER_TINTS.blue }}
                whileTap={{ scale: 0.98 }}
                className="cursor-pointer bg-blue-500/[0.04] dark:bg-blue-500/[0.08] transition-colors group"
                title={t('awt_view_bowler_title', 'Click to view full bowler profile & spell stats')}
              >
                <td className="py-2 sm:py-3 md:py-4 px-2 text-left min-w-0 align-middle">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className="font-bold text-base sm:text-lg md:text-xl text-[var(--foreground)] truncate tracking-tight group-hover:text-blue-500 transition-colors leading-tight"
                      title={cleanPlayerName(currentBowler.name) || t('psm_select_player', 'Select Player')}
                    >
                      {cleanPlayerName(currentBowler.name) || t('psm_select_player', 'Select Player')}
                    </span>
                    {maxOversLimit !== undefined && maxOversLimit > 0 && (
                      <span
                        className={`text-xs font-bold px-1.5 py-0.5 rounded-full uppercase tracking-wider shrink-0 leading-none ${
                          isQuotaReached
                            ? 'bg-red-500/15 text-red-600 dark:text-red-400 border border-red-500/30'
                            : 'bg-blue-500/10 text-blue-600 dark:text-blue-400'
                        }`}
                      >
                        {isQuotaReached ? t('awt_quota', 'Quota Reached') : `${t('awt_max_pre', 'Max')} ${maxOversLimit} ${t('dls_ov_suffix', 'ov')}`}
                      </span>
                    )}
                  </div>
                </td>
                {/* Bowler figures are plain tabular text (navjank audit H3):
                    the digit-roll is reserved for the main innings total on
                    the score page; tbody already carries num-font. */}
                {/* Overs */}
                <td className="py-2 sm:py-3 md:py-4 px-1 sm:px-2 text-right font-semibold text-sm sm:text-base md:text-lg text-[var(--muted-foreground)] align-middle">
                  {overs}
                </td>
                {/* Maidens */}
                <td className="py-2 sm:py-3 md:py-4 px-1 sm:px-2 text-right font-medium text-sm sm:text-base md:text-lg text-[var(--muted-foreground)] align-middle">
                  {maidens}
                </td>
                {/* Runs Conceded */}
                <td className="py-2 sm:py-3 md:py-4 px-1 sm:px-2 text-right font-bold text-sm sm:text-base md:text-lg text-[var(--foreground)] align-middle">
                  {runs}
                </td>
                {/* Wickets: slight visual emphasis */}
                <td className="py-2 sm:py-3 md:py-4 px-1 sm:px-2 text-right font-black text-base sm:text-lg md:text-xl text-blue-600 dark:text-blue-400 align-middle">
                  {wickets}
                </td>
                {/* Economy Rate: slight visual emphasis */}
                <td className="py-2 sm:py-3 md:py-4 px-2 text-right font-bold text-sm sm:text-base md:text-lg text-foreground/90 align-middle">
                  {econ}
                </td>
              </motion.tr>
            )}
          </AnimatePresence>
        </tbody>
      </table>
    </div>
  );
});
