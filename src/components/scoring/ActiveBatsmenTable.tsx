import React from 'react';
import { Player } from '@/domain/cricket/types';
import { strikeRate, cleanPlayerName } from '@/domain/cricket/formatters';
import { motion, AnimatePresence, useReducedMotion, Transition } from 'framer-motion';
import { StrikerLottieAnimation } from './StrikerLottieAnimation';
import { useLanguage } from '@/context/LanguageContext';
import { BROADCAST_GREEN, HOVER_TINTS } from '@/lib/theme/palette-constants';

interface ActiveBatsmenTableProps {
  striker?: Player;
  nonStriker?: Player;
  strikerIdx: number;
  nonStrikerIdx: number;
  accentColor?: string;
  onSelectBatsman: (params: {
    player: Player;
    isStriker?: boolean;
    isNonStriker?: boolean;
    battingPosition?: number;
  }) => void;
  onOpenBatterSelector?: (isStriker: boolean) => void;
}

const DEFAULT_PLAYER: Player = {
  id: 'placeholder',
  name: 'Select Player',
  runs: 0,
  balls: 0,
  fours: 0,
  sixes: 0,
  dotBalls: 0,
  isDismissed: false,
  battingHand: 'Right-hand Batsman',
  battingPosition: '1',
  ballLog: [],
  bowlersFaced: {},
  runsVsBowler: {},
};

export const ActiveBatsmenTable = React.memo(function ActiveBatsmenTable({
  striker,
  nonStriker,
  strikerIdx,
  nonStrikerIdx,
  accentColor = BROADCAST_GREEN,
  onSelectBatsman,
  onOpenBatterSelector,
}: ActiveBatsmenTableProps) {
  const { t } = useLanguage();
  const shouldReduceMotion = useReducedMotion();
  
  const getSr = (p?: Player) => (p ? strikeRate(p.runs || 0, p.balls || 0).toFixed(1) : '0.0');

  const getPlayerKey = (player?: Player, isStrikerSlot?: boolean) => {
    if (!player || player.id === 'placeholder' || !player.name || player.name === 'Select Player') {
      return isStrikerSlot ? 'slot_striker' : 'slot_non_striker';
    }
    return player.id || player.name;
  };

  const players = React.useMemo(() => [
    { player: striker || DEFAULT_PLAYER, isStriker: true, idx: strikerIdx },
    { player: nonStriker || DEFAULT_PLAYER, isStriker: false, idx: nonStrikerIdx },
  ], [striker, nonStriker, strikerIdx, nonStrikerIdx]);

  const layoutTransition: Transition = shouldReduceMotion
    ? { duration: 0 }
    : {
        type: 'spring',
        stiffness: 300,
        damping: 26,
        mass: 0.8,
      };

  return (
    <div className="w-full overflow-hidden select-none">
      <table className="w-full border-collapse table-fixed">
        <thead>
          <tr className="border-b border-[var(--border)] text-[var(--muted-foreground)] text-xs sm:text-sm md:text-sm">
            <th className="text-left font-bold tracking-wider uppercase py-1 sm:py-2 px-2 w-[43%] sm:w-[48%]">
              {t('sb_batsman', 'BATSMAN')}
            </th>
            <th className="text-right font-semibold uppercase py-1 sm:py-2 px-1 sm:px-2 w-[11%] sm:w-[10%]">
              R
            </th>
            <th className="text-right font-semibold uppercase py-1 sm:py-2 px-1 sm:px-2 w-[11%] sm:w-[10%]">
              B
            </th>
            <th className="text-right font-semibold uppercase py-1 sm:py-2 px-1 sm:px-2 w-[10%] sm:w-[9%]">
              4s
            </th>
            <th className="text-right font-semibold uppercase py-1 sm:py-2 px-1 sm:px-2 w-[10%] sm:w-[9%]">
              6s
            </th>
            <th className="text-right font-semibold uppercase py-1 sm:py-2 px-2 w-[15%] sm:w-[14%]">
              SR
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border/40 num-font">
          <AnimatePresence initial={false}>
            {players.map(({ player, isStriker, idx }) => (
              <motion.tr
                key={getPlayerKey(player, isStriker)}
                layout="position"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95 }}
                transition={{
                  layout: layoutTransition,
                  opacity: { duration: 0.2 },
                }}
                onClick={() => {
                  // Dead-click fix (2026-12-19): a placeholder slot
                  // opens the batter selector instead of a fake
                  // 'Select Player' profile; real rows keep profile.
                  if (!player || player.id === 'placeholder' || !player.name || player.name === 'Select Player') {
                    onOpenBatterSelector?.(isStriker);
                    return;
                  }
                  onSelectBatsman({
                    player: player!,
                    isStriker,
                    isNonStriker: !isStriker,
                    battingPosition: idx + 1,
                  });
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    (e.currentTarget as HTMLElement).click();
                  }
                }}
                whileHover={{ scale: 1.01, backgroundColor: isStriker ? 'rgb(var(--brand-500-rgb) / 0.15)' : HOVER_TINTS.grey }}
                whileTap={{ scale: 0.98 }}
                className={`cursor-pointer transition-colors group ${
                  isStriker 
                    ? 'bg-emerald-500/[0.04] dark:bg-emerald-500/[0.08]' 
                    : 'hover:bg-muted/50'
                }`}
                title={`${t('sb_click_view_pre', 'Click to view')} ${isStriker ? t('abt_striker_word', 'striker') : t('abt_nonstriker_word', 'non-striker')} ${t('sb_click_view_post', 'profile')}`}
              >
                <td className="py-2 sm:py-3 md:py-4 px-2 text-left min-w-0 align-middle">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`font-bold text-base sm:text-lg md:text-xl text-[var(--foreground)] truncate tracking-tight transition-colors leading-tight ${
                        isStriker ? 'group-hover:text-emerald-500' : 'group-hover:text-blue-500'
                      }`}
                      title={cleanPlayerName(player!.name) || t('psm_select_player', 'Select Player')}
                    >
                      {cleanPlayerName(player!.name) || t('psm_select_player', 'Select Player')}
                    </span>
                    {isStriker && (
                      <span className="inline-flex items-center gap-1 shrink-0">
                        <span className="flex relative shrink-0 h-2 w-2 ml-0.5" role="img" aria-label={t('abt_active_striker', 'Active Striker')} title={t('abt_active_striker', 'Active Striker')}>
                          <span className="animate-ping absolute inline-flex bg-broadcast-green opacity-75 rounded-full h-full w-full" />
                          <span className="relative inline-flex bg-broadcast-green rounded-full h-2 w-2" />
                        </span>
                        <StrikerLottieAnimation accentColor={accentColor} />
                      </span>
                    )}
                  </div>
                </td>
                {/* Per-player figures are plain tabular text (navjank audit H3):
                    the digit-roll is reserved for the main innings total on
                    the score page; tbody already carries num-font. */}
                <td className="py-2 sm:py-3 md:py-4 px-1 sm:px-2 text-right font-black text-base sm:text-lg md:text-xl text-[var(--foreground)] align-middle">
                  {player!.runs ?? 0}
                </td>
                <td className="py-2 sm:py-3 md:py-4 px-1 sm:px-2 text-right font-semibold text-sm sm:text-base md:text-lg text-[var(--muted-foreground)] align-middle">
                  {player!.balls ?? 0}
                </td>
                <td className="py-2 sm:py-3 md:py-4 px-1 sm:px-2 text-right font-medium text-sm sm:text-base md:text-lg text-[var(--muted-foreground)] align-middle">
                  {player!.fours ?? 0}
                </td>
                <td className="py-2 sm:py-3 md:py-4 px-1 sm:px-2 text-right font-medium text-sm sm:text-base md:text-lg text-[var(--muted-foreground)] align-middle">
                  {player!.sixes ?? 0}
                </td>
                <td className="py-2 sm:py-3 md:py-4 px-2 text-right font-bold text-sm sm:text-base md:text-lg text-foreground/90 align-middle">
                  {getSr(player!)}
                </td>
              </motion.tr>
            ))}
          </AnimatePresence>
        </tbody>
      </table>
    </div>
  );
});
