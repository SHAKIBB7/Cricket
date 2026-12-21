'use client';

import React, { useState, useMemo } from 'react';
import dynamic from 'next/dynamic';
import {
  Download,
  Users,
  Shield,
  Flame,
  History,
} from 'lucide-react';
import { EventSourcedMatchEngine } from '@/domain/cricket/match-engine/EventSourcedMatchEngine';
import { InningsData, Player, Bowler, Partnership, FallOfWicket } from '@/domain/cricket/types';
import { DlsEngine } from '@/domain/cricket/dls/DlsEngine';
import { ScoreboardTheme } from '@/lib/theme/scoreboard-themes';
import {
  strikeRate,
  economyRate,
  currentRunRate,
  requiredRunRate,
  cleanPlayerName,
  playerNameKey,
} from '@/domain/cricket/formatters';
import { getBattedPlayers, getDidNotBatPlayers, isRetiredHurt } from '@/domain/cricket/battingCard';
import { teamPlayerNames } from '@/domain/teams/playerIdentity';
import { TeamBadgeIcon } from '@/components/common/TeamBadgeIcon';
import { MotionNumber } from '@/components/common/MotionNumber';
import { TargetProgressBar } from '@/components/scoring/TargetProgressBar';
import { MatchProgressBar } from '@/components/scoring/MatchProgressBar';
import { usePdfDownload } from '@/features/scoring/pdf/usePdfDownload';
import { BackButton } from '@/components/navigation';
import { useLanguage } from '@/context/LanguageContext';
import { buildOverTimeline } from '@/components/scoring/overTimeline';
import { BROADCAST_GREEN, BRAND_HEX } from '@/lib/theme/palette-constants';

const BatsmanProfileModal = dynamic(
  () => import('@/components/modals/BatsmanProfileModal').then((mod) => mod.BatsmanProfileModal || mod.default),
  { ssr: false }
);
const BowlerProfileModal = dynamic(
  () => import('@/components/modals/BowlerProfileModal').then((mod) => mod.BowlerProfileModal || mod.default),
  { ssr: false }
);

interface IntegratedScoreboardProps {
  engine: EventSourcedMatchEngine;
  selectedTheme: ScoreboardTheme;
  onClose: () => void;
  onSelectBatsman?: (data: {
    player: Player;
    isStriker?: boolean;
    isNonStriker?: boolean;
    battingPosition?: number;
    partnerships?: Partnership[];
    fallOfWickets?: FallOfWicket[];
  }) => void;
  onSelectBowler?: (data: {
    bowler: Bowler;
    isCurrentlyBowling?: boolean;
    ongoingOverLog?: string[];
    ongoingMatchOver?: number;
    fallOfWickets?: FallOfWicket[];
  } | Bowler) => void;
  initialInnings?: 1 | 2;
}

export const IntegratedScoreboard = React.memo(function IntegratedScoreboard({
  engine,
  selectedTheme,
  onClose,
  onSelectBatsman,
  onSelectBowler,
  initialInnings,
}: IntegratedScoreboardProps) {
  const { t } = useLanguage();
  const [selectedInnings, setSelectedInnings] = useState<1 | 2>(
    initialInnings || (engine.currentInningsNumber as 1 | 2) || 1
  );

  // Fallback internal profile states if parent does not provide callbacks
  const [internalSelectedBatsman, setInternalSelectedBatsman] = useState<{
    player: Player;
    isStriker?: boolean;
    isNonStriker?: boolean;
    battingPosition?: number;
    partnerships?: Partnership[];
    fallOfWickets?: FallOfWicket[];
  } | null>(null);

  const [internalSelectedBowler, setInternalSelectedBowler] = useState<{
    bowler: Bowler;
    isCurrentlyBowling?: boolean;
    ongoingOverLog?: string[];
    ongoingMatchOver?: number;
    fallOfWickets?: FallOfWicket[];
  } | null>(null);

  const getStableBatsman = (p: Player, idx: number): Player => {
    if (p.id && p.id.trim() !== '') return p;
    const clean = cleanPlayerName(p.name).toLowerCase().replace(/[^a-z0-9]/g, '_');
    return {
      ...p,
      id: `inn-${selectedInnings}-batter-${idx}-${clean || 'player'}`,
    };
  };

  const getStableBowler = (b: Bowler, idx: number): Bowler => {
    if (b.id && b.id.trim() !== '') return b;
    const clean = cleanPlayerName(b.name).toLowerCase().replace(/[^a-z0-9]/g, '_');
    return {
      ...b,
      id: `inn-${selectedInnings}-bowler-${idx}-${clean || 'player'}`,
    };
  };

  const handleSelectBatsman = (data: {
    player: Player;
    isStriker?: boolean;
    isNonStriker?: boolean;
    battingPosition?: number;
    partnerships?: Partnership[];
    fallOfWickets?: FallOfWicket[];
  }) => {
    if (onSelectBatsman) {
      onSelectBatsman(data);
    } else {
      setInternalSelectedBatsman(data);
    }
  };

  const handleSelectBowler = (data: {
    bowler: Bowler;
    isCurrentlyBowling?: boolean;
    ongoingOverLog?: string[];
    ongoingMatchOver?: number;
    fallOfWickets?: FallOfWicket[];
  }) => {
    if (onSelectBowler) {
      onSelectBowler(data);
    } else {
      setInternalSelectedBowler(data);
    }
  };

  const targetInn: InningsData =
    selectedInnings === 2 && engine.secondInnings
      ? engine.secondInnings
      : engine.firstInnings;

  const isLiveInnings = engine.currentInningsNumber === selectedInnings && !engine.isMatchCompleted;

  const isDlsApplied = Boolean(engine.advancedSettings?.dlsApplied);

  const liveDls = useMemo(() => {
    if (!isDlsApplied || selectedInnings !== 2 || !engine.firstInnings) return null;
    const originalOvers = engine.advancedSettings?.originalTotalOvers || engine.totalOvers;
    const team1TotalRuns = engine.firstInnings.totalRuns;
    const team2OversAvailable = engine.totalOvers;
    const team2WicketsLost = targetInn.totalWickets;
    const team2CurrentRuns = targetInn.totalRuns;
    const team2CurrentOversBowled = DlsEngine.ballsToOversNotation(targetInn.totalBalls);
    const matchType = (originalOvers <= 20 ? 'T20' : 'ODI') as 'T20' | 'ODI';

    return DlsEngine.calculate({
      originalOvers,
      team1TotalRuns,
      team2OversAvailable,
      team2WicketsLost,
      team2CurrentOversBowled,
      team2CurrentRuns,
      matchType,
    });
  }, [isDlsApplied, selectedInnings, engine, targetInn.totalWickets, targetInn.totalRuns, targetInn.totalBalls]);

  const { targetCrr, rrr, neededRuns, remainingBalls } = useMemo(() => {
    const crr = currentRunRate(targetInn.totalRuns, targetInn.totalBalls);
    const remaining = Math.max(0, engine.totalOvers * 6 - targetInn.totalBalls);
    const needed = Math.max(0, engine.targetScore - targetInn.totalRuns);
    const req = requiredRunRate(needed, remaining);
    return { targetCrr: crr, rrr: req, neededRuns: needed, remainingBalls: remaining };
  }, [targetInn.totalRuns, targetInn.totalBalls, engine.totalOvers, engine.targetScore]);

  // Batted / did-not-bat classification comes from the shared domain helper
  // (domain/cricket/battingCard). The previous inline filter could not see
  // squad members who never received a player slot, and misclassified
  // openers who had faced only wides as "yet to bat".
  const { battedPlayers, unbattedPlayers } = useMemo(() => {
    const squadNames = teamPlayerNames(
      targetInn.team === engine.teamA
        ? engine.advancedSettings?.teamASquad
        : engine.advancedSettings?.teamBSquad
    );
    return {
      battedPlayers: getBattedPlayers(targetInn),
      unbattedPlayers: getDidNotBatPlayers(targetInn, squadNames),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetInn.players, targetInn.totalRuns, targetInn.totalBalls, targetInn.strikerIdx, targetInn.nonStrikerIdx]);

  // Active bowler figures
  const activeBowlers = useMemo(() => {
    return targetInn.bowlers.filter((b, idx) => {
      if (b.ballsBowled > 0 || b.runs > 0 || b.wickets > 0) return true;
      if (
        isLiveInnings &&
        idx === targetInn.currentBowlerIdx &&
        b.name &&
        b.name.trim() !== '' &&
        b.name !== 'Select Player'
      ) {
        return true;
      }
      return false;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetInn.bowlers, targetInn.totalBalls, targetInn.totalRuns, isLiveInnings, targetInn.currentBowlerIdx]);

  // Total Extras calculation
  const totalExtras = useMemo(() => {
    return (
      targetInn.wideRuns +
      targetInn.nbRuns +
      targetInn.byeRuns +
      targetInn.lbRuns +
      targetInn.penaltyRuns
    );
  }, [targetInn.wideRuns, targetInn.nbRuns, targetInn.byeRuns, targetInn.lbRuns, targetInn.penaltyRuns]);

  // Over timeline (TAIMUR, 2026-12-21): per-over runs +
  // ball-by-ball + bowler short name, for the selected innings
  // (the innings tabs above switch it with the rest of the card).
  const overTimeline = useMemo(
    () =>
      buildOverTimeline(
        targetInn,
        {
          wideRun: engine.advancedSettings?.wideRun,
          noBallRun: engine.advancedSettings?.noBallRun,
        },
        { isLiveInnings }
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [targetInn, engine.advancedSettings?.wideRun, engine.advancedSettings?.noBallRun, isLiveInnings]
  );

  const {
    isGenerating: isExportingPdf,
    downloadPdf,
  } = usePdfDownload();

  const handleDownloadPdf = async () => {
    if (!engine) return;
    await downloadPdf(engine.toScorecard());
  };

  return (
    <div className="animate-in fade-in slide-in-from-bottom-2 duration-300 ease-out max-w-4xl mx-auto w-full flex flex-col gap-3 pb-8 select-none">
      {/* ── STICKY TOP REVERSIBLE ACTION HEADER ── */}
      <div className="sticky top-0 z-30 -mx-1 sm:-mx-2 bg-card/90 backdrop-blur-xl border-b border-border/50 shadow-xs rounded-b-2xl px-3 sm:px-4 py-2 sm:py-2.5">
        <div className="flex items-center gap-2 sm:gap-3 w-full">
          <BackButton
            onClick={onClose}
            label="Back to Live Scoring"
            variant="pill"
            title={t('sb_back_title', 'Return to live scoring cockpit')}
            className="flex-1 sm:flex-initial justify-center !min-h-[42px] !py-2 text-xs font-bold !rounded-xl"
          />

          <button
            type="button"
            onClick={handleDownloadPdf}
            disabled={isExportingPdf}
            className="flex-1 sm:flex-initial bg-[var(--primary)] hover:opacity-90 disabled:opacity-50 text-[var(--primary-foreground)] font-extrabold py-2 sm:py-2.5 px-3 sm:px-4 rounded-xl text-xs shadow-sm transition-all active:scale-95 flex items-center justify-center gap-1.5 min-h-[42px] cursor-pointer"
            title={t('sb_pdf_title', 'Download PDF Scorecard')}
          >
            <Download className="w-4 h-4 shrink-0" />
            <span className="truncate">{t('sb_download_pdf', 'Download PDF')}</span>
          </button>
        </div>
      </div>

      {/* ── INNINGS SELECTOR TABS ── */}
      <div className="flex items-center bg-muted/60 p-1 rounded-xl border border-border/40 gap-1">
        <button
          type="button"
          onClick={() => setSelectedInnings(1)}
          className={`flex-1 py-2 px-3 rounded-lg text-xs font-bold transition-all text-center flex items-center justify-center gap-1.5 truncate ${
            selectedInnings === 1
              ? 'bg-[var(--primary)] text-[var(--primary-foreground)] shadow-xs'
              : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-card/50'
          }`}
        >
          <span className="truncate">{t('sb_inn1_pre', '1st Inn:')} {engine.firstInnings.team}</span>
          <span className="num-font opacity-90 shrink-0 font-extrabold">
            <MotionNumber value={engine.firstInnings.totalRuns} />/<MotionNumber value={engine.firstInnings.totalWickets} />
          </span>
        </button>

        {engine.secondInnings && (
          <button
            type="button"
            onClick={() => setSelectedInnings(2)}
            className={`flex-1 py-2 px-3 rounded-lg text-xs font-bold transition-all text-center flex items-center justify-center gap-1.5 truncate ${
              selectedInnings === 2
                ? 'bg-[var(--primary)] text-[var(--primary-foreground)] shadow-xs'
                : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-card/50'
            }`}
          >
            <span className="truncate">{t('sb_inn2_pre', '2nd Inn:')} {engine.secondInnings.team}</span>
            <span className="num-font opacity-90 shrink-0 font-extrabold">
              <MotionNumber value={engine.secondInnings.totalRuns} />/<MotionNumber value={engine.secondInnings.totalWickets} />
            </span>
          </button>
        )}
      </div>

      {/* ── COMPACT INNINGS OVERVIEW BANNER (EXACT REFERENCE DESIGN RECREATION) ── */}
      <div
        className="rounded-[26px] sm:rounded-[28px] shadow-[0_16px_36px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.12)] p-3.5 sm:p-5 text-white relative overflow-hidden transition-all duration-300 border border-emerald-500/25"
        style={{
          background: `linear-gradient(135deg, ${selectedTheme.deep} 0%, ${selectedTheme.primary} 60%, ${selectedTheme.secondary} 100%)`,
        }}
      >
        {/* Cricket Stadium Floodlit Atmosphere Backdrop */}
        <div className="absolute inset-0 pointer-events-none overflow-hidden rounded-[26px] sm:rounded-[28px]">
          <div className="absolute -top-10 left-1/2 -translate-x-1/2 w-4/5 h-28 bg-emerald-400/15 blur-2xl rounded-full" />
          <div className="absolute top-1 right-1/4 w-28 h-32 bg-emerald-300/10 rotate-12 blur-xl" />
          <div className="absolute top-1 left-1/4 w-28 h-32 bg-emerald-300/10 -rotate-12 blur-xl" />
          <div className="absolute bottom-0 inset-x-0 h-3/5 bg-gradient-to-t from-emerald-600/20 via-emerald-800/10 to-transparent" />
          <svg className="absolute inset-0 w-full h-full opacity-[0.08]" viewBox="0 0 600 200" fill="none" preserveAspectRatio="none">
            <circle cx="150" cy="40" r="30" fill={BROADCAST_GREEN} filter="blur(15px)" />
            <circle cx="450" cy="40" r="30" fill={BROADCAST_GREEN} filter="blur(15px)" />
            <path d="M 0 150 Q 300 110 600 150 L 600 200 L 0 200 Z" fill={BRAND_HEX[500]} />
            <line x1="150" y1="40" x2="140" y2="150" stroke="#ffffff" strokeWidth="1.5" strokeOpacity="0.3" />
            <line x1="450" y1="40" x2="460" y2="150" stroke="#ffffff" strokeWidth="1.5" strokeOpacity="0.3" />
          </svg>
        </div>

        <div className="grid items-start grid-cols-[1.18fr_1fr] sm:grid-cols-2 gap-2 sm:gap-3 relative z-10">
          {/* Team & Innings Indicator */}
          <div className="flex flex-col items-start min-w-0 pr-1 space-y-1 text-left">
            <div className="flex items-center gap-2 min-w-0 text-left w-full">
              <div className="relative shrink-0 w-12 h-12 sm:w-14 sm:h-14 rounded-full border-2 border-emerald-400/75 p-0.5 sm:p-1 flex items-center justify-center bg-emerald-950/60 shadow-[0_0_12px_rgba(16,185,129,0.35),inset_0_1px_1px_rgba(255,255,255,0.15)] ring-1 ring-emerald-500/20">
                <TeamBadgeIcon
                  type={targetInn.team === engine.teamA ? 'home' : 'away'}
                  size="sm"
                  variant="circle"
                />
              </div>
              <div className="flex flex-col justify-center min-w-0 flex-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="font-black text-base sm:text-xl tracking-tight uppercase truncate leading-tight drop-shadow-xs">
                    {targetInn.team || engine.teamA || 'HUNGRY XL'}
                  </span>
                  {isLiveInnings && (
                    <span className="flex relative shrink-0 h-2.5 w-2.5" title={t('sb_live_innings', 'Live Innings')}>
                      <span className="animate-ping absolute inline-flex bg-emerald-400 opacity-60 rounded-full h-full w-full" />
                      <span className="relative inline-flex bg-emerald-400 rounded-full h-2.5 w-2.5 shadow-[0_0_8px_#10b981]" />
                    </span>
                  )}
                </div>
                <span className="text-sm sm:text-xs font-semibold text-emerald-100/80 tracking-wide leading-tight mt-0.5">
                  {selectedInnings === 1 ? t('sb_inn1', '1st Innings') : t('sb_inn2_chase', '2nd Innings Chase')}
                </span>
              </div>
            </div>

            {/* Single Statistics Pill (Below Innings Label - Target & CRR Swapped) */}
            {selectedInnings === 2 && engine.targetScore > 0 ? (
              <div className="flex flex-col items-start gap-1 mt-1.5">
                <div className="inline-flex items-center flex-wrap rounded-full bg-black/35 border border-emerald-500/25 px-3 py-1 self-start select-none gap-x-1.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                  <span className="text-xs sm:text-sm font-bold uppercase tracking-wider text-emerald-200/80">
                    {isDlsApplied ? t('sb_revised_target', 'Revised Target (DLS):') : t('sb_target_label', 'Target:')}
                  </span>
                  <span className="text-xs sm:text-sm font-black text-broadcast-green num-font [font-variant-numeric:tabular-nums]">
                    <MotionNumber value={engine.targetScore} />
                  </span>
                  <span className="text-emerald-500/35 font-light text-xs">|</span>
                  <span className="text-xs sm:text-sm font-bold uppercase tracking-wider text-emerald-200/80">
                    {t('crr', 'CRR')}:
                  </span>
                  <span className="text-xs sm:text-sm font-black text-white num-font [font-variant-numeric:tabular-nums]">
                    <MotionNumber value={targetCrr.toFixed(2)} mode="decimal" />
                  </span>
                </div>

                {/* Dedicated TOTAL OVERS Display Directly Below TARGET */}
                <div
                  data-testid="total-overs-display"
                  className="inline-flex items-center rounded-full bg-black/25 border border-emerald-500/20 px-2.5 py-0.5 select-none gap-1.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
                  title={`${t('sb_total_overs_title', 'Total Scheduled Match Overs')}: ${Math.max(1, Number(engine.totalOvers) || Number(engine.advancedSettings?.originalTotalOvers) || 20)}`}
                >
                  <span className="text-xs sm:text-xs font-bold uppercase tracking-wider text-emerald-200/80">
                    {t('sb_overs_caps', 'OVERS')}
                  </span>
                  <span className="text-emerald-500/35 font-light text-xs select-none">|</span>
                  <span className="text-sm sm:text-xs font-black text-white num-font [font-variant-numeric:tabular-nums]">
                    <MotionNumber value={Math.max(1, Number(engine.totalOvers) || Number(engine.advancedSettings?.originalTotalOvers) || 20)} />
                  </span>
                </div>
              </div>
            ) : (
              <div className="inline-flex items-center rounded-full bg-black/35 border border-emerald-500/25 px-3.5 py-1 mt-1.5 self-start select-none shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                <span className="text-xs sm:text-xs font-bold uppercase tracking-wider text-emerald-200/80 mr-1.5">
                  {t('crr', 'CRR')}:
                </span>
                <span className="text-xs sm:text-sm font-black text-white num-font [font-variant-numeric:tabular-nums]">
                  <MotionNumber value={targetCrr.toFixed(2)} mode="decimal" />
                </span>
              </div>
            )}
          </div>

          {/* Right Frosted Glass Score Panel */}
          <div className="flex flex-col justify-between items-center min-w-0 bg-emerald-950/40 dark:bg-black/35 border border-emerald-400/20 rounded-2xl p-2.5 sm:p-3 shadow-[inset_0_1px_1px_rgba(255,255,255,0.08),0_4px_16px_rgba(0,0,0,0.25)] relative">
            {/* Primary Score */}
            <div className="flex flex-col items-center justify-center w-full pt-1 pb-0.5">
              <div className="inline-flex items-baseline justify-center num-font leading-none select-none">
                <span className="font-black text-3xl sm:text-4xl lg:text-5xl tracking-tight text-emerald-50 drop-shadow-xs [font-variant-numeric:tabular-nums]">
                  <MotionNumber value={targetInn.totalRuns} />
                </span>
                <span className="text-xl sm:text-2xl lg:text-3xl font-light text-emerald-300/40 mx-1 select-none">
                  /
                </span>
                <span className="font-black text-2xl sm:text-3xl lg:text-4xl tracking-tight text-white [font-variant-numeric:tabular-nums]">
                  <MotionNumber value={targetInn.totalWickets} />
                </span>
              </div>
            </div>

            {/* Horizontal Divider */}
            <div className="border-t border-emerald-400/15 w-full my-1.5" />

            {/* Overs & Balls Left Strip */}
            <div className="flex items-center justify-between w-full text-xs font-semibold select-none px-0.5">
              <div className="flex items-baseline gap-1">
                <span className="text-xs sm:text-xs font-bold tracking-widest text-emerald-200/90 uppercase">
                  {t('sb_over', 'OVER')}
                </span>
                <span className="num-font font-black text-white text-xs sm:text-sm [font-variant-numeric:tabular-nums]">
                  <MotionNumber value={targetInn.oversString} mode="cricket-overs" />
                </span>
              </div>

              <span className="text-emerald-400/20 font-light text-xs">|</span>

              <div className="flex flex-col items-center">
                <span className="font-black num-font text-emerald-300 text-xs sm:text-sm leading-none [font-variant-numeric:tabular-nums]">
                  <MotionNumber value={remainingBalls} />
                </span>
                <span className="text-[8px] font-bold tracking-widest text-emerald-200/90 uppercase leading-none mt-0.5">
                  {t('sb_balls_left', 'BALLS LEFT')}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* DLS Par Score Strip (Shown ONLY when DLS is applied to this match) */}
        {isDlsApplied && liveDls && selectedInnings === 2 && !engine.isMatchCompleted && (
          <div className="border-t border-emerald-400/15 mt-2.5 pt-2 flex items-center justify-between flex-wrap gap-2 text-xs font-semibold relative z-10">
            <div className="flex items-center gap-1.5 text-cyan-300">
              <span className="font-extrabold tracking-wider bg-cyan-500/20 px-1.5 py-0.5 rounded text-xs border border-cyan-400/30">
                {t('sb_dls_par', 'DLS PAR')}
              </span>
              <span className="font-extrabold num-font text-white [font-variant-numeric:tabular-nums]"><MotionNumber value={liveDls.parScore} /></span>
              <span className="text-white/40">•</span>
              {targetInn.totalRuns > liveDls.parScore ? (
                <span className="text-broadcast-green font-bold">+{targetInn.totalRuns - liveDls.parScore} {t('sb_ahead', 'Ahead')}</span>
              ) : targetInn.totalRuns < liveDls.parScore ? (
                <span className="text-rose-400 font-bold">{targetInn.totalRuns - liveDls.parScore} {t('sb_behind', 'Behind')}</span>
              ) : (
                <span className="text-amber-300 font-bold">{t('sb_level', 'Level')}</span>
              )}
            </div>
            {!liveDls.isMinimumOversMet && (
              <span className="text-xs text-amber-300/80 font-normal">
                ({liveDls.minimumOversRequired} {t('sb_min_ov_post', 'ov min for legal result)')}
              </span>
            )}
          </div>
        )}

        {/* Dedicated Innings Progress Frosted Glass Panel (Chase or 1st Innings) */}
        <div className="w-full mt-2.5 sm:mt-3 rounded-2xl bg-black/35 border border-emerald-400/15 p-2.5 sm:p-3 relative z-10 shadow-[inset_0_1px_1px_rgba(255,255,255,0.05)]">
          {selectedInnings === 2 && engine.targetScore > 0 ? (
            <TargetProgressBar
              currentRuns={targetInn.totalRuns}
              targetRuns={engine.targetScore}
              ballsRemaining={remainingBalls}
              totalOvers={engine.totalOvers}
              rrr={rrr}
              isDlsApplied={isDlsApplied}
              isMatchCompleted={engine.isMatchCompleted}
            />
          ) : (
            <MatchProgressBar
              currentBalls={targetInn.totalBalls}
              totalOvers={engine.totalOvers}
              crr={targetCrr}
            />
          )}
        </div>
      </div>

      {/* ── BATTING SCORECARD ── */}
      <div className="bg-[var(--card)] border border-border/70 rounded-2xl shadow-elev1 overflow-hidden">
        <div className="bg-muted/40 border-b border-border/60 px-3.5 py-2 flex items-center justify-between">
          <span className="font-extrabold text-caption uppercase tracking-wider text-[var(--foreground)] flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>{t('sb_batting', 'Batting')}</span>
          </span>
          <span className="text-sm font-bold text-[var(--muted-foreground)] num-font">
            {targetInn.totalRuns} {t('runs', 'Runs')} • {targetInn.totalWickets} {t('wickets', 'Wickets')}
          </span>
        </div>

        <div className="overflow-x-auto table-scroll-container">
          <table className="w-full text-caption border-collapse">
            <thead>
              <tr className="border-b border-border/40 text-[var(--muted-foreground)] text-sm uppercase font-bold bg-muted/20">
                <th className="py-2 px-3 text-left align-middle">{t('scoreboard_batter_col', 'Batter')}</th>
                <th className="py-2 px-2 text-right align-middle">R</th>
                <th className="py-2 px-2 text-right align-middle">B</th>
                <th className="py-2 px-2 text-right align-middle">4s</th>
                <th className="py-2 px-2 text-right align-middle">6s</th>
                <th className="py-2 px-3 text-right align-middle">SR</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/30 num-font">
              {battedPlayers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-4 text-center italic text-[var(--muted-foreground)] text-xs">
                    {t('sb_no_batting', 'No batting data recorded yet')}
                  </td>
                </tr>
              ) : (
                battedPlayers.map((p, idx) => {
                  const stableBatter = getStableBatsman(p, idx);
                  const isStriker =
                    isLiveInnings &&
                    targetInn.strikerIdx !== undefined &&
                    ((p.id && targetInn.players[targetInn.strikerIdx]?.id === p.id) ||
                      playerNameKey(targetInn.players[targetInn.strikerIdx]?.name) === playerNameKey(p.name));
                  const isNonStriker =
                    isLiveInnings &&
                    targetInn.nonStrikerIdx !== undefined &&
                    ((p.id && targetInn.players[targetInn.nonStrikerIdx]?.id === p.id) ||
                      playerNameKey(targetInn.players[targetInn.nonStrikerIdx]?.name) === playerNameKey(p.name));
                  const isCurrentBatter = isStriker || isNonStriker;

                  return (
                    <tr
                      key={stableBatter.id || `batter-${idx}`}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.currentTarget !== e.target) return;
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          (e.currentTarget as HTMLElement).click();
                        }
                      }}
                      onClick={() => {
                        handleSelectBatsman({
                          player: stableBatter,
                          isStriker,
                          isNonStriker,
                          battingPosition: idx + 1,
                          partnerships: targetInn.pastPartnerships,
                          fallOfWickets: targetInn.fallOfWickets,
                        });
                      }}
                      className={`hover:bg-muted/40 cursor-pointer transition-colors ${
                        isCurrentBatter ? 'bg-emerald-500/[0.05] dark:bg-emerald-500/[0.08]' : ''
                      }`}
                      title={t('sb_view_batsman', 'Click to view batsman profile')}
                    >
                      <td className="py-2.5 px-3 text-left align-middle">
                        <div className="flex flex-col min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleSelectBatsman({
                                  player: stableBatter,
                                  isStriker,
                                  isNonStriker,
                                  battingPosition: idx + 1,
                                  partnerships: targetInn.pastPartnerships,
                                  fallOfWickets: targetInn.fallOfWickets,
                                });
                              }}
                              className="font-bold text-[var(--foreground)] truncate text-body-small hover:underline hover:text-emerald-600 dark:hover:text-emerald-400 text-left cursor-pointer focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 rounded-xs touch-manipulation"
                              title={`${t('sb_click_view_pre', 'Click to view')} ${cleanPlayerName(stableBatter.name)} ${t('sb_click_view_post', 'profile')}`}
                              aria-label={`${t('sb_view_profile_batsman_pre', 'View profile for batsman')} ${cleanPlayerName(stableBatter.name)}`}
                            >
                              {cleanPlayerName(stableBatter.name)}
                            </button>
                            {isStriker && (
                              <span className="bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-extrabold text-xs px-1.5 py-0.2 rounded-full leading-tight">
                                {t('striker', 'Striker')}*
                              </span>
                            )}
                            {isNonStriker && (
                              <span className="bg-blue-500/15 text-blue-600 dark:text-blue-400 font-extrabold text-xs px-1.5 py-0.2 rounded-full leading-tight">
                                {t('non_striker', 'Non-striker')}
                              </span>
                            )}
                          </div>
                          <span className="text-sm text-[var(--muted-foreground)] font-medium leading-tight">
                            {p.isDismissed ? (
                              <span className="text-red-500 dark:text-red-400">
                                {p.dismissalText || p.dismissalType || t('sb_out_word', 'out')}
                              </span>
                            ) : isRetiredHurt(p) ? (
                              <span className="text-amber-600 dark:text-amber-400 font-medium">
                                {t('sb_retired_hurt', 'retired hurt (not out)')}
                              </span>
                            ) : (
                              <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                                {t('sb_not_out', 'not out')}
                              </span>
                            )}
                          </span>
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-right font-black text-sm text-[var(--foreground)] align-middle">
                        <MotionNumber value={p.runs} />
                      </td>
                      <td className="py-2.5 px-2 text-right text-[var(--muted-foreground)] align-middle">
                        <MotionNumber value={p.balls} />
                      </td>
                      <td className="py-2.5 px-2 text-right text-[var(--muted-foreground)] align-middle">
                        <MotionNumber value={p.fours} />
                      </td>
                      <td className="py-2.5 px-2 text-right text-[var(--muted-foreground)] align-middle">
                        <MotionNumber value={p.sixes} />
                      </td>
                      <td className="py-2.5 px-3 text-right font-bold text-[var(--foreground)] align-middle">
                        <MotionNumber value={strikeRate(p.runs, p.balls).toFixed(1)} mode="decimal" />
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Extras & Totals Strip */}
        <div className="bg-muted/30 border-t border-border/60 px-3.5 py-2 flex items-center justify-between flex-wrap gap-2 text-xs">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="font-bold text-[var(--foreground)]">{t('sb_extras', 'Extras:')}</span>
            <span className="font-extrabold num-font text-emerald-600 dark:text-emerald-400">
              <MotionNumber value={totalExtras} />
            </span>
            <span className="text-sm text-[var(--muted-foreground)] num-font">
              (w <MotionNumber value={targetInn.wideRuns} />, nb <MotionNumber value={targetInn.nbRuns} />, b <MotionNumber value={targetInn.byeRuns} />, lb{' '}
              <MotionNumber value={targetInn.lbRuns} />
              {targetInn.penaltyRuns > 0 ? <>, pen <MotionNumber value={targetInn.penaltyRuns} /></> : ''})
            </span>
          </div>

          <div className="flex items-center gap-1 num-font text-sm font-bold text-[var(--foreground)]">
            <span>{t('sb_total', 'Total:')} </span>
            <span className="font-black text-body-small">
              <MotionNumber value={targetInn.totalRuns} />/<MotionNumber value={targetInn.totalWickets} />
            </span>
            <span className="text-[var(--muted-foreground)]">
              (<MotionNumber value={targetInn.oversString} mode="cricket-overs" /> {t('scoreboard_ov_abbr', 'Ov')}, RR <MotionNumber value={targetCrr.toFixed(2)} mode="decimal" />)
            </span>
          </div>
        </div>

        {/* Yet to bat (live) / Did not bat (completed) — a completed
            scorecard must still list the players who did not bat. */}
        {unbattedPlayers.length > 0 && (
          <div className="px-3.5 py-2 border-t border-border/40 bg-[var(--card)] text-sm">
            <span className="font-bold text-[var(--muted-foreground)] uppercase mr-1.5">
              {engine.isMatchCompleted ? 'Did not bat:' : 'Yet to bat:'}
            </span>
            <span className="text-[var(--foreground)] font-medium">
              {unbattedPlayers.map((p, uIdx) => {
                const stableBatter = getStableBatsman(p, battedPlayers.length + uIdx);
                return (
                  <button
                    key={stableBatter.id || `unbatted-${uIdx}`}
                    type="button"
                    onClick={() => {
                      handleSelectBatsman({
                        player: stableBatter,
                        isStriker: false,
                        isNonStriker: false,
                        battingPosition: battedPlayers.length + uIdx + 1,
                        partnerships: targetInn.pastPartnerships,
                        fallOfWickets: targetInn.fallOfWickets,
                      });
                    }}
                    className="hover:underline hover:text-emerald-600 dark:hover:text-emerald-400 font-medium cursor-pointer inline bg-transparent border-0 p-0 text-inherit text-left touch-manipulation"
                    title={t('sb_view_batsman', 'Click to view batsman profile')}
                    aria-label={`${t('sb_view_profile_batsman_pre', 'View profile for batsman')} ${cleanPlayerName(stableBatter.name)}`}
                  >
                    {cleanPlayerName(stableBatter.name)}{uIdx < unbattedPlayers.length - 1 ? ', ' : ''}
                  </button>
                );
              })}
            </span>
          </div>
        )}
      </div>

      {/* ── BOWLING FIGURES ── */}
      <div className="bg-[var(--card)] border border-border/70 rounded-2xl shadow-elev1 overflow-hidden">
        <div className="bg-muted/40 border-b border-border/60 px-3.5 py-2 flex items-center justify-between">
          <span className="font-extrabold text-caption uppercase tracking-wider text-[var(--foreground)] flex items-center gap-1.5">
            <Shield className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            <span>{t('sb_bowling', 'Bowling')}</span>
          </span>
          <span className="text-sm font-bold text-[var(--muted-foreground)] num-font">
            {activeBowlers.length} Bowler{activeBowlers.length === 1 ? '' : 's'} Used
          </span>
        </div>

        <div className="overflow-x-auto table-scroll-container">
          <table className="w-full text-caption border-collapse">
            <thead>
              <tr className="border-b border-border/40 text-[var(--muted-foreground)] text-sm uppercase font-bold bg-muted/20">
                <th className="py-2 px-3 text-left align-middle">{t('bowler', 'Bowler')}</th>
                <th className="py-2 px-2 text-right align-middle">O</th>
                <th className="py-2 px-2 text-right align-middle">M</th>
                <th className="py-2 px-2 text-right align-middle">R</th>
                <th className="py-2 px-2 text-right text-blue-600 dark:text-blue-400 align-middle">W</th>
                <th className="py-2 px-3 text-right align-middle">{t('center_econ', 'Econ')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/30 num-font">
              {activeBowlers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-4 text-center italic text-[var(--muted-foreground)] text-xs">
                    {t('sb_no_bowling', 'No bowling data recorded yet')}
                  </td>
                </tr>
              ) : (
                activeBowlers.map((b, idx) => {
                  const stableBowler = getStableBowler(b, idx);
                  const isCurrentBowler =
                    isLiveInnings &&
                    targetInn.currentBowlerIdx !== undefined &&
                    ((b.id && targetInn.bowlers[targetInn.currentBowlerIdx]?.id === b.id) ||
                      playerNameKey(targetInn.bowlers[targetInn.currentBowlerIdx]?.name) === playerNameKey(b.name));

                  return (
                    <tr
                      key={stableBowler.id || stableBowler.name || `bowler-${idx}`}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.currentTarget !== e.target) return;
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          (e.currentTarget as HTMLElement).click();
                        }
                      }}
                      onClick={() => {
                        handleSelectBowler({
                          bowler: stableBowler,
                          isCurrentlyBowling: isCurrentBowler && !targetInn.isOverComplete,
                          ongoingOverLog: isCurrentBowler ? targetInn.thisOverLog : [],
                          ongoingMatchOver: Math.floor(targetInn.totalBalls / 6) + 1,
                          fallOfWickets: targetInn.fallOfWickets,
                        });
                      }}
                      className={`hover:bg-muted/40 cursor-pointer transition-colors ${
                        isCurrentBowler ? 'bg-blue-500/[0.05] dark:bg-blue-500/[0.08]' : ''
                      }`}
                      title={t('sb_view_bowler', 'Click to view bowler profile')}
                    >
                      <td className="py-2.5 px-3 text-left align-middle">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleSelectBowler({
                                bowler: stableBowler,
                                isCurrentlyBowling: isCurrentBowler && !targetInn.isOverComplete,
                                ongoingOverLog: isCurrentBowler ? targetInn.thisOverLog : [],
                                ongoingMatchOver: Math.floor(targetInn.totalBalls / 6) + 1,
                                fallOfWickets: targetInn.fallOfWickets,
                              });
                            }}
                            className="font-bold text-[var(--foreground)] truncate text-body-small hover:underline hover:text-blue-600 dark:hover:text-blue-400 text-left cursor-pointer focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 rounded-xs touch-manipulation"
                            title={`${t('sb_click_view_pre', 'Click to view')} ${cleanPlayerName(stableBowler.name)} ${t('sb_click_view_post', 'profile')}`}
                            aria-label={`${t('sb_view_profile_bowler_pre', 'View profile for bowler')} ${cleanPlayerName(stableBowler.name)}`}
                          >
                            {cleanPlayerName(stableBowler.name)}
                          </button>
                          {isCurrentBowler && (
                            <span className="bg-blue-500/15 text-blue-600 dark:text-blue-400 font-extrabold text-xs px-1.5 py-0.2 rounded-full leading-tight">
                              {t('sb_bowling', 'Bowling')}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-right font-medium text-[var(--foreground)] align-middle">
                        <MotionNumber value={`${Math.floor(b.ballsBowled / 6)}.${b.ballsBowled % 6}`} mode="cricket-overs" />
                      </td>
                      <td className="py-2.5 px-2 text-right text-[var(--muted-foreground)] align-middle">
                        <MotionNumber value={b.maidens} />
                      </td>
                      <td className="py-2.5 px-2 text-right font-medium text-[var(--foreground)] align-middle">
                        <MotionNumber value={b.runs} />
                      </td>
                      <td className="py-2.5 px-2 text-right font-black text-sm text-blue-600 dark:text-blue-400 align-middle">
                        <MotionNumber value={b.wickets} />
                      </td>
                      <td className="py-2.5 px-3 text-right font-bold text-[var(--foreground)] align-middle">
                        <MotionNumber value={economyRate(b.runs, b.ballsBowled).toFixed(2)} mode="decimal" />
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ── FALL OF WICKETS (SPACE-EFFICIENT CHIP STREAM) ── */}
      <div className="bg-[var(--card)] border border-border/70 rounded-2xl shadow-elev1 p-3">
        <div className="flex items-center justify-between mb-2">
          <span className="font-extrabold text-caption uppercase tracking-wider text-[var(--foreground)] flex items-center gap-1.5">
            <Flame className="w-3.5 h-3.5 text-red-500" />
            <span>{t('sb_fow', 'Fall of Wickets')}</span>
          </span>
          <span className="text-sm text-[var(--muted-foreground)] num-font">
            {targetInn.fallOfWickets.length} {t('wickets', 'Wickets')}
          </span>
        </div>

        {targetInn.fallOfWickets.length === 0 ? (
          <p className="italic text-[var(--muted-foreground)] text-xs py-1">
            {t('sb_no_wickets', 'No wickets fallen in this innings.')}
          </p>
        ) : (
          <div className="flex items-center flex-wrap gap-1.5">
            {targetInn.fallOfWickets.map((f, i) => {
              const matchedBatter = targetInn.players.find(
                (p) =>
                  (f.playerId && p.id && f.playerId === p.id) ||
                  playerNameKey(p.name) === playerNameKey(f.player)
              );

              return (
                <div
                  key={i}
                  className="inline-flex items-center bg-muted/50 border border-border/50 rounded-lg px-2 py-1 text-xs gap-1.5"
                >
                  <span className="font-black text-red-500 num-font">
                    {f.wicket}-{f.score}
                  </span>
                  {matchedBatter ? (
                    <button
                      type="button"
                      onClick={() => {
                        const bIdx = targetInn.players.indexOf(matchedBatter);
                        handleSelectBatsman({
                          player: getStableBatsman(matchedBatter, bIdx >= 0 ? bIdx : i),
                          battingPosition: bIdx >= 0 ? bIdx + 1 : undefined,
                          partnerships: targetInn.pastPartnerships,
                          fallOfWickets: targetInn.fallOfWickets,
                        });
                      }}
                      className="text-[var(--foreground)] font-semibold truncate max-w-[120px] hover:underline hover:text-emerald-600 dark:hover:text-emerald-400 cursor-pointer text-left touch-manipulation"
                      title={`${t('sb_click_view_pre', 'Click to view')} ${cleanPlayerName(f.player)} ${t('sb_click_view_post', 'profile')}`}
                      aria-label={`${t('sb_view_profile_batsman_pre', 'View profile for batsman')} ${cleanPlayerName(f.player)}`}
                    >
                      {cleanPlayerName(f.player)}
                    </button>
                  ) : (
                    <span className="text-[var(--foreground)] font-semibold truncate max-w-[120px]">
                      {cleanPlayerName(f.player)}
                    </span>
                  )}
                  <span className="text-xs text-[var(--muted-foreground)] num-font">
                    ({f.over} {t('dls_ov_suffix', 'ov')})
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>


      {/* ── OVER TIMELINE (TAIMUR, 2026-12-21) ──
          Bottom of the scoreboard: every over of the selected
          innings — over number, bowler short name (first three
          letters), ball-by-ball chips and the over total. */}
      <div
        data-testid="over-timeline"
        className="bg-[var(--card)] border border-border/70 rounded-2xl shadow-elev1 overflow-hidden"
      >
        <div className="bg-muted/40 border-b border-border/60 px-3.5 py-2 flex items-center justify-between">
          <span className="font-extrabold text-caption uppercase tracking-wider text-[var(--foreground)] flex items-center gap-1.5">
            <History className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>{t('sb_over_timeline', 'Over Timeline')}</span>
          </span>
          <span className="text-sm font-bold text-[var(--muted-foreground)] num-font">
            {overTimeline.length} {t('scoreboard_ov_abbr', 'Ov')}
          </span>
        </div>

        {overTimeline.length === 0 ? (
          <p className="italic text-[var(--muted-foreground)] text-xs px-3.5 py-3">
            {t('sb_no_over_timeline', 'No overs bowled yet in this innings.')}
          </p>
        ) : (
          <div className="divide-y divide-border/30">
            {overTimeline.map((entry) => (
              <div
                key={entry.over}
                data-testid={`over-timeline-row-${entry.over}`}
                className={`flex flex-col gap-1.5 px-3 py-2.5 ${
                  entry.isCurrent ? 'bg-emerald-500/[0.06] dark:bg-emerald-500/[0.09]' : ''
                }`}
              >
                {/* Over number + bowler short name + over total */}
                <div className="flex items-center gap-2 min-w-0">
                  <span className="shrink-0 inline-flex items-baseline gap-1">
                    <span className="text-xs font-bold uppercase tracking-wider text-[var(--muted-foreground)]">
                      {t('scoreboard_ov_abbr', 'Ov')}
                    </span>
                    <span className="num-font font-black text-base leading-none text-[var(--foreground)]">
                      {entry.over}
                    </span>
                  </span>

                  <span
                    className="shrink-0 inline-flex items-center gap-1 rounded-full bg-blue-500/10 border border-blue-500/25 px-2 py-0.5 text-xs font-extrabold tracking-wide text-blue-700 dark:text-blue-300"
                    title={entry.bowlerNames.map((n) => cleanPlayerName(n)).join(' + ')}
                  >
                    {entry.bowlerShorts.join(' + ') || '—'}
                    {entry.isCurrent && (
                      <span className="relative flex h-1.5 w-1.5" title={t('sb_over_timeline_current', 'Current over')}>
                        <span className="animate-ping absolute inline-flex bg-emerald-400 opacity-60 rounded-full h-full w-full" />
                        <span className="relative inline-flex bg-emerald-500 rounded-full h-1.5 w-1.5" />
                      </span>
                    )}
                  </span>

                  <span className="ml-auto shrink-0 inline-flex items-baseline gap-1.5">
                    {entry.wickets > 0 && (
                      <span className="num-font text-xs font-extrabold text-red-500">
                        {entry.wickets}W
                      </span>
                    )}
                    <span className="num-font font-black text-base leading-none text-[var(--foreground)]">
                      = {entry.runs}
                    </span>
                  </span>
                </div>

                {/* Ball-by-ball chips — full row width so an
                    extras-heavy over (9-10 balls) stays on one
                    line at 360px. */}
                <span className="flex flex-wrap items-center gap-1 min-w-0">
                  {entry.balls.map((ball, ballIdx) => {
                    const isWkt =
                      ball === 'W' || ball === 'Out' || ball.includes('+W') || ball.startsWith('W-');
                    const isSix = ball === '6';
                    const isFour = ball === '4';
                    const isExtra = ball.startsWith('Wd') || ball.startsWith('Nb');
                    const isDot = ball === '0';
                    const chipClasses = isWkt
                      ? 'bg-red-600 text-white border-red-500'
                      : isSix
                      ? 'bg-purple-600 text-white border-purple-500'
                      : isFour
                      ? 'bg-blue-600 text-white border-blue-500'
                      : isExtra
                      ? 'bg-amber-500 text-slate-950 border-amber-400'
                      : isDot
                      ? 'bg-[var(--muted)] text-[var(--foreground)] border-[var(--border)]'
                      : 'bg-[var(--primary)] text-[var(--primary-foreground)] border-emerald-500';
                    return (
                      <span
                        key={ballIdx}
                        className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full border px-1 text-xs font-bold num-font ${chipClasses}`}
                      >
                        {ball}
                      </span>
                    );
                  })}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Fallback Internal Profile Modals when parent does not supply callbacks */}
      {!onSelectBatsman && (
        <BatsmanProfileModal
          player={internalSelectedBatsman?.player || null}
          isOpen={!!internalSelectedBatsman}
          onClose={() => setInternalSelectedBatsman(null)}
          isStriker={internalSelectedBatsman?.isStriker}
          isNonStriker={internalSelectedBatsman?.isNonStriker}
          battingPosition={internalSelectedBatsman?.battingPosition}
          partnerships={internalSelectedBatsman?.partnerships ?? targetInn.pastPartnerships}
          fallOfWickets={internalSelectedBatsman?.fallOfWickets ?? targetInn.fallOfWickets}
        />
      )}

      {!onSelectBowler && (
        <BowlerProfileModal
          bowler={internalSelectedBowler?.bowler || null}
          isOpen={!!internalSelectedBowler}
          onClose={() => setInternalSelectedBowler(null)}
          isCurrentlyBowling={internalSelectedBowler?.isCurrentlyBowling}
          ongoingOverLog={internalSelectedBowler?.ongoingOverLog}
          ongoingMatchOver={internalSelectedBowler?.ongoingMatchOver}
          fallOfWickets={internalSelectedBowler?.fallOfWickets ?? targetInn.fallOfWickets}
          advancedSettings={engine.advancedSettings}
        />
      )}
    </div>
  );
});
