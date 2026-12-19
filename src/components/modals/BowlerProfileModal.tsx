'use client';

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bowler, FallOfWicket, AdvancedSettings } from '@/domain/cricket/types';
import { cleanPlayerName, economyRate, oversString, playerNameKey } from '@/domain/cricket/formatters';
import { DotBallAnalytics } from '@/domain/cricket/analytics/DotBallAnalytics';
import { X, Award, Pencil, Check, Share2, Loader2 } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { MODAL_VARIANTS, BACKDROP_VARIANTS } from '@/lib/animations';
import { shareProfileCardImage, type BowlerCardInput } from '@/features/scoring/share/ProfileShareCard';
import { wicketsTakenByBowler, isPenaltyToken } from '@/domain/cricket/analytics/wicketsTaken';
import { overRunsScored } from '@/domain/cricket/analytics/overLog';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { useLanguage } from '@/context/LanguageContext';
import { MotionNumber } from '@/components/common/MotionNumber';
import { BackButton } from '@/components/navigation';

interface BowlerProfileModalProps {
 bowler: Bowler | null;
 isOpen: boolean;
 onClose: () => void;
 isCurrentlyBowling?: boolean;
 ongoingOverLog?: string[];
 ongoingMatchOver?: number;
 fallOfWickets?: FallOfWicket[];
 advancedSettings?: AdvancedSettings;
 onRenamePlayer?: (bowlerId: string, newName: string) => Promise<boolean | void> | boolean | void;
 /** Optional match context line printed on the share card. */
 matchContext?: string;
}

export function BowlerProfileModal({
 bowler,
 isOpen,
 onClose,
 isCurrentlyBowling = false,
 ongoingOverLog = [],
 ongoingMatchOver = 1,
 fallOfWickets = [],
 advancedSettings,
 onRenamePlayer,
 matchContext,
}: BowlerProfileModalProps) {
 const [mounted, setMounted] = useState(false);

 useEffect(() => {
   setMounted(true);
 }, []);

 useEffect(() => {
   const handleKeyDown = (e: KeyboardEvent) => {
     if (e.key === 'Escape') onClose();
   };
   if (isOpen) {
     window.addEventListener('keydown', handleKeyDown);
     document.body.style.overflow = 'hidden';
   }
   return () => {
     window.removeEventListener('keydown', handleKeyDown);
     document.body.style.overflow = 'unset';
   };
 }, [isOpen, onClose]);

 const modalContent = (
  <AnimatePresence>
    {isOpen && bowler && (
      <BowlerProfileModalContent
        key={bowler.id || bowler.name}
        bowler={bowler}
        onClose={onClose}
        isCurrentlyBowling={isCurrentlyBowling}
        ongoingOverLog={ongoingOverLog}
        ongoingMatchOver={ongoingMatchOver}
        fallOfWickets={fallOfWickets}
        onRenamePlayer={onRenamePlayer}
        matchContext={matchContext}
        advancedSettings={advancedSettings}
      />
    )}
  </AnimatePresence>
 );

 if (mounted && typeof document !== 'undefined') {
   return createPortal(modalContent, document.body);
 }
 return modalContent;
}

function BowlerProfileModalContent({
 bowler,
 onClose,
 isCurrentlyBowling,
 ongoingOverLog,
 ongoingMatchOver,
 fallOfWickets,
 onRenamePlayer,
 matchContext,
 advancedSettings,
}: any) {
 // Focus trap (Phase 2D): bespoke dark shell kept by design; the trap
 // completes its accessibility set (portal + dialog + Escape + lock).
 const { t } = useLanguage();
 const trapRef = useFocusTrap<HTMLDivElement>(true);
 const initialName = cleanPlayerName(bowler.name);
 const [currentName, setCurrentName] = React.useState(initialName);
 const [isEditing, setIsEditing] = React.useState(false);
 const [editNameValue, setEditNameValue] = React.useState(initialName);
 const [isSaving, setIsSaving] = React.useState(false);
 const [validationError, setValidationError] = React.useState<string | null>(null);

 React.useEffect(() => {
   const n = cleanPlayerName(bowler.name);
   setCurrentName(n);
   setEditNameValue(n);
 }, [bowler.name]);

 // Name editing follows the same rule as the batsman profile
 // (TAIMUR, 2026-11-10): only the bowler who is bowling right now
 // may be renamed; every other profile view is read-only.
 const canEditName = !!isCurrentlyBowling && !!onRenamePlayer;
 React.useEffect(() => {
   if (!canEditName && isEditing) {
     setIsEditing(false);
     setValidationError(null);
   }
 }, [canEditName, isEditing]);

 const handleSaveRename = async () => {
   const trimmed = cleanPlayerName(editNameValue).trim().replace(/\s+/g, ' ');
   if (!trimmed) {
     setValidationError('Bowler name cannot be empty.');
     return;
   }
   if (trimmed.length > 50) {
     setValidationError('Bowler name cannot exceed 50 characters.');
     return;
   }
   if (!/[a-zA-Z0-9\u0980-\u09FF]/.test(trimmed)) {
     setValidationError('Bowler name must contain valid letters or numbers.');
     return;
   }
   if (playerNameKey(trimmed) === playerNameKey(currentName)) {
     setIsEditing(false);
     setValidationError(null);
     return;
   }
   setIsSaving(true);
   try {
     // E: a handler returning false (or no handler at all) is a
     // FAILED rename — stay in edit mode with an error instead
     // of showing the new name as if it saved.
     const result = onRenamePlayer
       ? await onRenamePlayer(bowler.id, trimmed)
       : false;
     if (result === false) {
       setValidationError('Failed to rename player. Please try again.');
       return;
     }
     setCurrentName(trimmed);
     setIsEditing(false);
     setValidationError(null);
   } catch (err: any) {
     setValidationError(err?.message || 'Failed to rename bowler.');
   } finally {
     setIsSaving(false);
   }
 };

 const handleCancelRename = () => {
   setEditNameValue(currentName);
   setIsEditing(false);
   setValidationError(null);
 };

 const name = currentName;
 const ballsBowled = bowler.ballsBowled || 0;
 const maidens = bowler.maidens || 0;
 const runs = bowler.runs || 0;
 const wickets = bowler.wickets || 0;
 const er = economyRate(runs, ballsBowled);

 // Combine completed overs with ongoing over if currently bowling
 const allOvers: { overNumber: number; log: string[];
 isOngoing?: boolean }[] = [
 ...(bowler.overHistory || []),
 ];
 // Share card (TAIMUR, 2026-11-10): one tap renders the whole
 // profile to a single PNG via ProfileShareCard and shares/saves it.
 const [isSharing, setIsSharing] = React.useState(false);
 const [shareFailed, setShareFailed] = React.useState(false);
 const handleShareProfile = async () => {
   if (isSharing) return;
   setIsSharing(true);
   try {
     // Audit 2026-11-10: the card and the modal section share ONE
     // wickets matcher (the two had diverged — the card dropped
     // legacy dismissal-text wickets the modal shows).
     const bowlerWickets = wicketsTakenByBowler(fallOfWickets, { id: bowler.id, name: currentName });
     const input: BowlerCardInput = {
       name: currentName,
       context: matchContext,
       oversText: oversString(ballsBowled),
       econText: er.toFixed(2),
       econColor: er < 8 ? '#34d399' : er < 12 ? '#fbbf24' : '#f87171',
       isCurrentlyBowling,
       ballsBowled,
       maidens,
       runs,
       wickets,
       dotBalls,
       dotPct: dotPercentage.toFixed(0),
       wides,
       noBalls,
       overs: allOvers.map((ov) => ({
         label: ov.isOngoing ? 'Cur Over' : `Over ${ov.overNumber}`,
         isOngoing: !!ov.isOngoing,
         log: ov.log.filter((t: string) => !isPenaltyToken(t)),
         runs: calculateOverRuns(ov.log),
         wickets: getWicketsForOver(ov.overNumber).map((w: any) => ({
           player: cleanPlayerName(w.player),
           detail: `${w.wicket}-${w.score}, ${w.over} ov`,
         })),
       })),
       wicketsTaken: bowlerWickets.map((w: FallOfWicket) => ({
         player: cleanPlayerName(w.player),
         detail: `${w.wicket}-${w.score} (${w.over} ov)`,
       })),
     };
     const outcome = await shareProfileCardImage('bowler', input);
     if (outcome === 'failed') {
       // Audit 2026-11-10: a failed render used to be silent — the
       // spinner just stopped. Show a brief failure state instead.
       setShareFailed(true);
       setTimeout(() => setShareFailed(false), 2500);
     }
   } finally {
     setIsSharing(false);
   }
 };


 if (isCurrentlyBowling && ongoingOverLog.length > 0) {
 // Audit 2026-11-10: never show the same over twice. At an exact
 // over boundary the completed over is already in overHistory
 // while the page still passes its log as "ongoing" — appending
 // would duplicate the row AND double-count dots/wides/no-balls.
 const existingIdx = allOvers.findIndex((o) => o.overNumber === ongoingMatchOver);
 if (existingIdx === -1) {
 allOvers.push({
 overNumber: ongoingMatchOver,
 log: [...ongoingOverLog],
 isOngoing: true,
 });
 } else if (allOvers[existingIdx].isOngoing) {
 allOvers[existingIdx] = { ...allOvers[existingIdx], log: [...ongoingOverLog] };
 }
 }

 // Audit 2026-11-10 (browser check): clamp to the balls actually
 // bowled — desynced logs (imported/edited data) otherwise print
 // Dot % above 100.
 const dotBalls = Math.min(DotBallAnalytics.countBowlerDotBallsFromOvers(allOvers), ballsBowled);
 const totalBallsConsidered = ballsBowled;
 const dotPercentage = totalBallsConsidered > 0 ? (dotBalls / totalBallsConsidered) * 100 : 0;
 const wides = DotBallAnalytics.countBowlerWidesFromOvers(allOvers);
 const noBalls = DotBallAnalytics.countBowlerNoBallsFromOvers(allOvers);
 const hasOverData = allOvers.length > 0 || ballsBowled === 0;

 // Total runs SCORED in an over — the shared engine-mirroring
 // accounting lives in analytics/overLog (audit 2026-11-10).
 const calculateOverRuns = (log: string[]) => overRunsScored(log, advancedSettings);

 // Ball circle formatting
 const getBallCircleStyle = (token: string) => {
 const t = token.trim();
 if (t === '4') return 'bg-emerald-600 text-white border-emerald-400';
 if (t === '6') return 'bg-teal-500 text-white border-teal-300 font-black';
 if (t === 'W' || t === 'Out' || t.startsWith('W-')) {
 return 'bg-red-600 text-white border-red-400 font-bold';
 }
 if (t === '0') return 'bg-slate-800 text-slate-400 border-slate-700';
 if (t.startsWith('Wd') || t.startsWith('Nb')) {
 return 'bg-amber-600/30 text-amber-300 border-amber-500 text-caption';
 }
 if (t.startsWith('B') || t.startsWith('LB')) {
 return 'bg-blue-900/30 text-blue-300 border-blue-600 text-caption';
 }
 return 'bg-slate-700 text-slate-100 border-slate-600';
 };

 // Find wickets that belong to an over
 const getWicketsForOver = (overNumber: number) => {
 return (fallOfWickets || []).filter((w: FallOfWicket) => {
 if (!w || !w.over) return false;
 try {
 const parts = String(w.over).split('.');
 const completedOvers = parseInt(parts[0], 10);
 return completedOvers + 1 === overNumber;
 } catch {
 return false;
 }
 });
 };

 // Wickets this bowler actually took — ONE matcher shared with
 // the share card (audit 2026-11-10): identity, stamped name, or
 // the dismissal's bowled-by slot. The old substring rule also
 // credited fielders and run-outs.
 const bowlerWicketsTaken = wicketsTakenByBowler(fallOfWickets, { id: bowler.id, name });

 // Economy tier color
 const getEconomyColor = (rate: number) => {
 if (rate <= 6.0) return 'text-emerald-400';
 if (rate <= 9.0) return 'text-amber-400';
 return 'text-red-400';
 };

 return (
 <motion.div
 ref={trapRef}
 role="dialog"
 aria-modal="true"
 variants={BACKDROP_VARIANTS}
 initial="hidden"
 animate="visible"
 exit="exit"
        className="fixed inset-0 !m-0 z-[60] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs p-0 sm:p-4"
 onClick={(e) => {
   if (e.target === e.currentTarget) {
     onClose();
   }
 }}
 >
 <motion.div
 variants={MODAL_VARIANTS}
 className="bg-slate-900 border-t sm:border border-slate-800 shadow-2xl overflow-hidden flex flex-col max-w-xl lg:max-w-2xl max-h-[calc(100dvh-1rem)] sm:max-h-[85vh] rounded-t-2xl sm:rounded-2xl text-slate-100 w-full"
 onClick={(e) => e.stopPropagation()}
 >
 {/* Clean app bar (TAIMUR, 2026-11-10 — Bowler Master B): mirrors
 the batsman profile — the drag-handle pill and the Done button
 are gone; the circular back button is the only control. */}
 <div className="flex items-center justify-between px-3 py-2 border-b border-slate-800 bg-slate-950/70 shrink-0">
 <div className="flex items-center gap-2 min-w-0">
 <BackButton
 onClick={onClose}
 showLabel={false}
 size="sm"
 variant="tinted"
 title={t('modal_close_bowler_profile', 'Close Bowler Profile')}
 className="w-9 h-9 p-0 rounded-full bg-slate-800/70 border border-slate-700/60 hover:bg-slate-700/70 shrink-0"
 />
 <span className="font-extrabold text-sm text-slate-100 truncate tracking-tight">
 {t('modal_bowler_profile', 'Bowler Profile')}
 </span>
 </div>
 <button
   type="button"
   onClick={handleShareProfile}
   disabled={isSharing}
   aria-label={t('modal_share_profile_image', 'Share profile as image')}
   title={t('modal_share_profile_image', 'Share profile as image')}
   className="w-9 h-9 rounded-full bg-slate-800/70 border border-slate-700/60 hover:bg-slate-700/70 flex items-center justify-center shrink-0 text-slate-200 disabled:opacity-60 transition-colors"
 >
   {isSharing ? <Loader2 className="w-4 h-4 animate-spin" /> : shareFailed ? <X className="w-4 h-4 text-red-400" /> : <Share2 className="w-4 h-4" />}
 </button>
 </div>
 {/* Header (TAIMUR, 2026-11-10 — Bowler Master B): slimmed to the
 batsman profile's shape — smaller avatar with a live dot badge
 while bowling, status on the meta line, no header X. */}
 <div className="border-b border-slate-800 bg-slate-950/40 px-4 py-3">
 <div className="flex items-center gap-3 min-w-0">
 <div className="relative shrink-0">
 <div className="bg-gradient-to-tr from-blue-600 to-indigo-500 flex items-center justify-center shadow-lg shadow-blue-500/20 border border-blue-400/30 overflow-hidden rounded-2xl text-white w-11 h-11">
 <img
 src="/assets/illustrations/opening_bowler.png"
 alt=""
 aria-hidden="true"
 className="object-contain drop-shadow w-8 h-8"
 />
 </div>
 {isCurrentlyBowling && (
 <span
 aria-hidden="true"
 className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-blue-400 border-2 border-slate-950 z-10 animate-pulse"
 />
 )}
 </div>
 <div className="min-w-0">
 <div className="flex items-center flex-wrap gap-2">
 {!isEditing || !canEditName ? (
   canEditName ? (
   <div
     className="flex items-center gap-1.5 min-w-0 group cursor-pointer"
     role="button"
     tabIndex={0}
     aria-label={t('modal_edit_bowler_name', 'Edit bowler name')}
     onClick={() => setIsEditing(true)}
     onKeyDown={(e) => {
       if (e.currentTarget !== e.target) return;
       if (e.key === 'Enter' || e.key === ' ') {
         e.preventDefault();
         setIsEditing(true);
       }
     }}
   >
     <h2
       className="font-extrabold tracking-tight truncate text-h3 max-w-none group-hover:text-blue-400 transition-colors"
       title={t('modal_edit_bowler_name_click', 'Click to edit bowler name')}
     >
       {name}
     </h2>
     <button
       type="button"
       onClick={(e) => {
         e.stopPropagation();
         setIsEditing(true);
       }}
       className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors shrink-0"
       title={t('modal_edit_bowler_name', 'Edit bowler name')}
       aria-label={t('modal_edit_bowler_name', 'Edit bowler name')}
     >
       <Pencil className="w-4 h-4 text-slate-400 group-hover:text-blue-400" />
     </button>
   </div>
   ) : (
     <h2 className="font-extrabold tracking-tight truncate text-h3 max-w-none">{name}</h2>
   )
 ) : (
   <div className="flex flex-col gap-2 w-full mt-0.5" onClick={(e) => e.stopPropagation()}>
     <div className="flex flex-col gap-2 w-full">
       <input
         type="text"
         value={editNameValue}
         onChange={(e) => {
           setEditNameValue(e.target.value);
           if (validationError) setValidationError(null);
         }}
         onKeyDown={(e) => {
           if (e.key === 'Enter') { e.stopPropagation(); handleSaveRename(); }
           if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); handleCancelRename(); }
         }}
         placeholder={t('modal_bowler_name_placeholder', 'Bowler name')}
         autoFocus
         maxLength={50}
         className="bg-slate-800/90 border border-blue-500/70 focus:border-blue-400 rounded-lg px-3.5 min-h-[44px] text-base font-bold text-white outline-none ring-1 ring-blue-500/30 w-full focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
       />
       <div className="flex items-center gap-2">
       <button
         type="button"
         onClick={handleSaveRename}
         disabled={isSaving}
         className="bg-blue-600 hover:bg-blue-500 active:scale-95 text-white font-bold min-h-[44px] px-4 rounded-lg text-sm flex items-center gap-1.5 shadow-sm shrink-0 transition-transform cursor-pointer"
         title={t('modal_save_bowler_name', 'Save bowler name')}
       >
         <Check className="w-3.5 h-3.5" />
         <span>{t('save', 'Save')}</span>
       </button>
       <button
         type="button"
         onClick={handleCancelRename}
         disabled={isSaving}
         className="bg-slate-800 hover:bg-slate-700 active:scale-95 text-slate-300 font-bold min-h-[44px] px-3 rounded-lg text-sm flex items-center gap-1.5 shrink-0 transition-transform cursor-pointer"
         title={t('cancel', 'Cancel')}
       >
         <X className="w-3.5 h-3.5" />
         <span>{t('cancel', 'Cancel')}</span>
       </button>
       </div>
     </div>
     {validationError && (
       <span className="text-sm font-semibold text-rose-400">
         {validationError}
       </span>
     )}
   </div>
 )}
 </div>
 <div className="flex items-center gap-2 text-caption mt-0.5">
 <span className="font-semibold text-slate-300">
 {oversString(ballsBowled)} {t('overs', 'Overs')}
 </span>
 <span>•</span>
 <span className={`font-black ${getEconomyColor(er)}`}>
 {t('center_econ', 'Econ')} {er.toFixed(2)}
 </span>
 {isCurrentlyBowling && (
 <>
 <span>•</span>
 <span className="text-blue-400 font-bold tracking-wide">{t('modal_current_bowler', 'CURRENT BOWLER')}</span>
 </>
 )}
 </div>
 </div>
 </div>

 </div>

 {/* Scrollable Content */}
 <div
   className="overflow-y-auto overscroll-contain flex-1 p-4 sm:p-5 space-y-3 sm:space-y-4 touch-pan-y pb-safe"
   style={{ WebkitOverflowScrolling: 'touch', overscrollBehaviorY: 'contain' }}
 >
 {/* Primary Bowling Statistics — Single Unified Row */}
 <div className="grid grid-cols-4 gap-px bg-slate-700/40 border border-slate-700/50 rounded-xl overflow-hidden text-center shadow-xs">
 <div className="bg-slate-800/60 px-1 py-3 flex flex-col items-center justify-center min-w-0">
 <span className="uppercase font-bold text-slate-400 text-caption tracking-wider truncate">{t('overs', 'Overs')}</span>
 <p className="font-black text-stat sm:text-h3 text-slate-100 mt-0.5 truncate"><MotionNumber value={oversString(ballsBowled)} mode="cricket-overs" /></p>
 </div>
 <div className="bg-slate-800/60 px-1 py-3 flex flex-col items-center justify-center min-w-0">
 <span className="uppercase font-bold text-slate-400 text-caption tracking-wider truncate">{t('center_maidens', 'Maidens')}</span>
 <p className="font-black text-stat sm:text-h3 text-slate-100 mt-0.5 truncate"><MotionNumber value={maidens} /></p>
 </div>
 <div className="bg-slate-800/60 px-1 py-3 flex flex-col items-center justify-center min-w-0">
 <span className="uppercase font-bold text-slate-400 text-caption tracking-wider truncate">{t('runs', 'Runs')}</span>
 <p className="font-black text-stat sm:text-h3 text-slate-100 mt-0.5 truncate"><MotionNumber value={runs} /></p>
 </div>
 <div className="bg-slate-800/60 px-1 py-3 flex flex-col items-center justify-center min-w-0">
 <span className="uppercase font-bold text-slate-400 text-caption tracking-wider truncate">{t('wickets', 'Wickets')}</span>
 <p className="font-black text-stat sm:text-h3 text-slate-100 mt-0.5 truncate"><MotionNumber value={wickets} /></p>
 </div>
 </div>

 {/* Audit 2026-11-10: the pressure strip and the over-by-over
 section are derived from over logs. A bowler who has bowled but
 has no recorded logs (legacy / imported records) must not be
 shown fabricated zeros — both sections hide in that case. */}
 {hasOverData && (<>
 {/* Pressure & Discipline (TAIMUR, 2026-11-10 — Bowler Master B):
 one four-across hairline strip, mirroring the batsman profile's
 Dot Ball strip — icons dropped, extras shown as their split. */}
 <div
 role="region"
 aria-label={t('modal_pressure_discipline', 'Pressure & Discipline')}
 className="grid grid-cols-4 gap-px bg-slate-700/40 border border-slate-700/50 rounded-xl overflow-hidden text-center shadow-xs"
 >
 <div className="bg-slate-800/60 px-1 py-3 flex flex-col items-center justify-center min-w-0">
 <span className="uppercase font-bold text-slate-400 text-caption tracking-wider truncate">{t('modal_dot_balls', 'Dot Balls')}</span>
 <p className="font-black text-stat sm:text-h3 text-slate-100 mt-0.5 truncate">{dotBalls}</p>
 </div>
 <div className="bg-slate-800/60 px-1 py-3 flex flex-col items-center justify-center min-w-0">
 <span className="uppercase font-bold text-slate-400 text-caption tracking-wider truncate">{t('modal_dot_pct', 'Dot %')}</span>
 <p className="font-black text-stat sm:text-h3 text-slate-100 mt-0.5 truncate">{dotPercentage.toFixed(0)}%</p>
 </div>
 <div className="bg-slate-800/60 px-1 py-3 flex flex-col items-center justify-center min-w-0">
 <span className="uppercase font-bold text-slate-400 text-caption tracking-wider truncate">{t('modal_wides', 'Wides')}</span>
 <p className="font-black text-stat sm:text-h3 text-slate-100 mt-0.5 truncate">{wides}</p>
 </div>
 <div className="bg-slate-800/60 px-1 py-3 flex flex-col items-center justify-center min-w-0">
 <span className="uppercase font-bold text-slate-400 text-caption tracking-wider truncate">{t('modal_no_balls', 'No Balls')}</span>
 <p className="font-black text-stat sm:text-h3 text-slate-100 mt-0.5 truncate">{noBalls}</p>
 </div>
 </div>

 {/* Over-by-Over Breakdown */}
 <div className="bg-slate-800/40 border border-slate-700/50 rounded-xl space-y-3 p-4">
 <div className="flex items-center justify-between">
 <span className="uppercase font-extrabold tracking-wider text-caption">
 {t('modal_over_by_over', 'Over-by-Over Deliveries')} ({allOvers.length})
 </span>
 <span className="flex items-baseline gap-1.5">
 <span className="text-slate-500 text-caption font-semibold uppercase tracking-wider">{t('center_econ', 'Econ')}</span>
 <span className={`font-black ${getEconomyColor(er)}`}>{er.toFixed(2)}</span>
 </span>
 </div>

 {allOvers.length === 0 ? (
 <div className="text-caption py-6">
 {t('modal_no_overs_spell', 'No overs completed yet in this spell.')}
 </div>
) : (
 <div className="divide-y divide-slate-800/80">
 {allOvers.map((ov, idx) => {
 const overRuns = calculateOverRuns(ov.log);
 const overWickets = getWicketsForOver(ov.overNumber);

 return (
 <div
 key={idx}
 className={`space-y-2 ${
 ov.isOngoing
 ? 'mt-2 p-3 rounded-xl border border-blue-600/30 bg-blue-950/25'
 : 'py-3 first:pt-0 last:pb-0'
 }`}
 >
 <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1.5">
 <span
 className={`text-caption font-black px-2 py-0.5 rounded-md border ${
 ov.isOngoing
 ? 'bg-blue-500/15 border-blue-500/30 text-blue-300'
 : 'bg-slate-800 border-slate-700/60 text-slate-200'
 }`}
 >
 {ov.isOngoing ? t('modal_cur_over', 'Cur Over') : `${t('live_over', 'Over')} ${ov.overNumber}`}
 </span>
 {ov.isOngoing && (
 <span className="rounded bg-blue-500/20 font-bold text-blue-400 px-2 py-0.5">
 LIVE
 </span>
 )}
 <span aria-hidden="true" className="w-px h-4 bg-slate-700/70" />
 <div className="flex flex-wrap items-center gap-1">
 {ov.log.filter((t) => !isPenaltyToken(t)).map((token, ballIdx) => (
 <div
 key={ballIdx}
 className={`w-6 h-6 rounded-full flex items-center justify-center ${token.length > 3 ? 'text-xs' : token.length > 2 ? 'text-xs' : 'text-caption'} font-bold border ${getBallCircleStyle(
 token
)} shadow-xs`}
 title={`${t('modal_ball_word', 'Ball')} ${ballIdx + 1}: ${token}`}
 >
 {token === '0' ? '0' : token}
 </div>
 ))}
 </div>
 <span aria-hidden="true" className="text-slate-500 font-black">=</span>
 {overRuns === 0 && !ov.isOngoing ? (
 <span className="text-caption font-black text-emerald-400 whitespace-nowrap">{t('modal_maiden', 'MAIDEN')}</span>
 ) : (
 <span className="text-caption font-extrabold text-slate-100 whitespace-nowrap">{overRuns} {t('modal_runs_word', 'runs')}</span>
 )}
 </div>

 {/* Fall of wickets during this over */}
 {overWickets.length > 0 && (
 <div className="border-t border-slate-800/80 pt-2 space-y-1">
 {overWickets.map((w: FallOfWicket, wIdx: number) => (
 <div
 key={wIdx}
 className="flex items-center bg-red-950/40 border border-red-900/40 p-1.5 rounded-lg text-caption gap-2"
 >
 <span className="bg-red-600 flex items-center justify-center font-black rounded-full text-caption w-4 h-4">
 W
 </span>
 <span className="font-extrabold text-white">
 {cleanPlayerName(w.player)}
 </span>
 <span className="text-caption">
 ({w.wicket}-{w.score}, {w.over} ov)
 </span>
 </div>
))}
 </div>
)}
 </div>
);
 })}
 </div>
)}
 </div>

 </>)}

 {/* Dismissals Credited in this Spell */}
 {bowlerWicketsTaken.length > 0 && (
 <div className="bg-slate-800/40 border border-slate-700/50 rounded-xl space-y-2.5 p-4">
 <div className="flex items-center uppercase font-extrabold gap-1.5 text-caption">
 <Award className="w-4 h-4" />
 <span>Wickets Taken in Match ({bowlerWicketsTaken.length})</span>
 </div>
 <div className="space-y-1.5">
 { bowlerWicketsTaken
 .map((w: FallOfWicket, wIdx: number) => (
 <div
 key={wIdx}
 className="bg-slate-900/60 border border-slate-800 flex items-center justify-between p-card rounded-lg text-caption"
 >
 <div className="flex items-center flex-1 min-w-0 gap-2">
 <span className="bg-red-500/20 font-black flex items-center justify-center shrink-0 rounded-md text-caption w-5 h-5">
 W{wIdx + 1}
 </span>
 <span className="font-bold truncate text-slate-100">{cleanPlayerName(w.player)}</span>
 </div>
 <span className="shrink-0 text-caption ml-2">
 {w.wicket}-{w.score} ({w.over} ov)
 </span>
 </div>
))}
 </div>
 </div>
)}
 </div>

 </motion.div>
 </motion.div>
);
}

export default BowlerProfileModal;

