'use client';

import React, { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  BarChart2,
  Play,
} from 'lucide-react';
/**
 * Performance fix programme 2026-11-15 (Fix 5): MatchRepository is
 * loaded dynamically inside the data load — its static chain
 * (repository -> SyncEngine -> Firebase + Supabase SDKs) previously
 * parsed as part of this route's initial bundle on every cold
 * mount. Behaviour and results are unchanged.
 */
async function loadMatchRepository() {
  return (await import('@/infrastructure/storage/MatchRepository')).MatchRepository;
}
import { MatchScorecard, Player, Bowler } from '@/domain/cricket/types';
import {
  strikeRate,
  cleanPlayerName,
  playerNameKey,
} from '@/domain/cricket/formatters';
import {
 buildPlayerIdentityIndex,
 playerRecordMatchesSelection,
} from '@/domain/cricket/analytics/playerIdentityIndex';
import { matchupKeyBelongsToBowler } from '@/domain/cricket/analytics/bowlerMatchup';
import { DotBallAnalytics } from '@/domain/cricket/analytics/DotBallAnalytics';
import { AnalyticsStatsSkeleton } from '@/components/common/Skeleton';
import { RevealImg } from '@/components/motion/MediaReveal';
import { preloadImages } from '@/lib/preload-images';
import { CompactDropdown } from '@/components/common/CompactDropdown';
import { useLanguage } from '@/context/LanguageContext';
import {
  playerProfileHref,
  resolvePlayerKey,
} from '@/features/players/careerStats';

export default function AnalyticsPage() {
  preloadImages('/assets/illustrations/batting_intent.png', '/assets/illustrations/strike_batsman.png', '/assets/illustrations/opening_bowler.png');
 const { t } = useLanguage();
 const router = useRouter();
 const [matches, setMatches] = useState<MatchScorecard[]>([]);
 const [selectedPlayerName, setSelectedPlayerName] = useState<string>('');
 const [selectedBowlerName, setSelectedBowlerName] = useState<string>('');
 const [loading, setLoading] = useState(true);
 const [loadError, setLoadError] = useState(false);
 const [loadAttempt, setLoadAttempt] = useState(0);

 useEffect(() => {
 let cancelled = false;
 async function load() {
 // Enterprise fix (2026-11-12): this load was the only page
 // load in the app with no guard — a Dexie rejection left the
 // page showing its empty state, indistinguishable from an
 // empty library. Failures now surface a retryable error state.
 try {
 const MatchRepository = await loadMatchRepository();
 const all = await MatchRepository.getAllMatches();
 if (cancelled) return;
 setLoadError(false);
 setMatches(all);

 // Default selections
 if (all.length > 0) {
 const first = all[0];
 if (first.firstInnings?.players?.[0]) {
 setSelectedPlayerName(cleanPlayerName(first.firstInnings.players[0].name));
 }
 if (first.firstInnings?.bowlers?.[0]) {
 setSelectedBowlerName(cleanPlayerName(first.firstInnings.bowlers[0].name));
 }
 }
 } catch (err) {
 console.error('[Analytics] Failed to load matches:', err);
 if (!cancelled) setLoadError(true);
 } finally {
 if (!cancelled) setLoading(false);
 }
 }
 load();
 return () => {
 cancelled = true;
 };
 }, [loadAttempt]);

 // Aggregate all unique batters and bowlers. Dedupe is by the
 // canonical playerNameKey (name-key fix 2026-12-07): case/spacing
 // spellings of one person list ONCE in the pickers (first spelling
 // seen stays the display label); selection matching downstream is
 // key-based too, so the surviving spelling still matches every
 // variant's records.
 const { allBatters, allBowlers } = useMemo(() => {
 const batters = new Set<string>();
 const bowlers = new Set<string>();
 const batterKeys = new Set<string>();
 const bowlerKeys = new Set<string>();
 const addName = (set: Set<string>, keys: Set<string>, raw: string) => {
 const n = cleanPlayerName(raw);
 if (!n) return;
 const k = playerNameKey(n);
 if (keys.has(k)) return;
 keys.add(k);
 set.add(n);
 };

 for (const m of matches) {
 m.firstInnings?.players?.forEach((p) => addName(batters, batterKeys, p.name));
 m.secondInnings?.players?.forEach((p) => addName(batters, batterKeys, p.name));
 m.firstInnings?.bowlers?.forEach((b) => addName(bowlers, bowlerKeys, b.name));
 m.secondInnings?.bowlers?.forEach((b) => addName(bowlers, bowlerKeys, b.name));
 }

 return { allBatters: batters, allBowlers: bowlers };
 }, [matches]);

 // F9-β4: learn every name variant each stable playerId has used, so
 // a renamed player's history unifies whichever variant is selected.
 const identityIndex = useMemo(() => buildPlayerIdentityIndex(matches), [matches]);

 // Aggregate Selected Batter Stats
 const {
 totalRuns,
 totalBalls,
 totalFours,
 totalSixes,
 totalDots,
 matchesBatted,
 overallSr,
 boundaryRunsPct,
 shotControl,
 battingIntent,
 } = useMemo(() => {
 let runs = 0;
 let balls = 0;
 let fours = 0;
 let sixes = 0;
 let dots = 0;
 let matchesCount = 0;

 for (const m of matches) {
 const findAndSum = (players?: Player[]) => {
 const p = players?.find((item) =>
 playerRecordMatchesSelection(identityIndex, item, selectedPlayerName)
 );
 if (p && (p.runs > 0 || p.balls > 0)) {
 runs += p.runs;
 balls += p.balls;
 fours += p.fours;
 sixes += p.sixes;
 dots += p.dotBalls || 0;
 matchesCount += 1;
 }
 };
 findAndSum(m.firstInnings?.players);
 findAndSum(m.secondInnings?.players);
 }

 const sr = strikeRate(runs, balls);
 const boundaryPct = runs > 0 ? ((fours * 4 + sixes * 6) / runs) * 100 : 0;
 const control = balls > 0 ? Math.max(0, 100 - (dots / balls) * 100) : 100;
 const intent = DotBallAnalytics.classifyBattingIntent(boundaryPct, control, sr, balls);

 return {
 totalRuns: runs,
 totalBalls: balls,
 totalFours: fours,
 totalSixes: sixes,
 totalDots: dots,
 matchesBatted: matchesCount,
 overallSr: sr,
 boundaryRunsPct: boundaryPct,
 shotControl: control,
 battingIntent: intent,
 };
 }, [matches, selectedPlayerName, identityIndex]);

 // Head-to-Head: Selected Batter vs Selected Bowler
 const { h2hBalls, h2hRuns } = useMemo(() => {
 let balls = 0;
 let runs = 0;

 for (const m of matches) {
 const checkH2H = (players?: Player[]) => {
 const p = players?.find((item) =>
 playerRecordMatchesSelection(identityIndex, item, selectedPlayerName)
 );
 if (p) {
 for (const [bKey, ballsFaced] of Object.entries(p.bowlersFaced || {})) {
 if (matchupKeyBelongsToBowler(bKey, selectedBowlerName, identityIndex)) {
 balls += ballsFaced;
 runs += p.runsVsBowler?.[bKey] || 0;
 }
 }
 }
 };
 checkH2H(m.firstInnings?.players);
 checkH2H(m.secondInnings?.players);
 }

 return { h2hBalls: balls, h2hRuns: runs };
 }, [matches, selectedPlayerName, selectedBowlerName, identityIndex]);

 const ongoingMatch = useMemo(() => matches.find((m) => m.status === 'ONGOING'), [matches]);

 return (
 <div className="max-w-5xl xl:max-w-6xl mx-auto space-y-4 sm:space-y-5 w-full pb-safe pb-8">
 {ongoingMatch && (
 <div className="flex items-center justify-end">
 <Link
 href={`/matches/score/${ongoingMatch.id}`}
 className="flex items-center bg-emerald-600 hover:bg-emerald-500 font-bold shadow-elev2 gap-1.5 py-2 rounded-xl text-caption min-h-[44px] px-3"
 >
 <Play className="fill-current w-3.5 h-3.5" />
 <span>{t('analytics_return_live', 'Return to Live Match')}</span>
 </Link>
 </div>
 )}

 {/* Header */}
 <div>
 <h1 className="font-black tracking-tight flex items-center text-h2 gap-2">
 <BarChart2 className="text-emerald-600 w-6 h-6" />
 <span>{t('analytics_title', 'Advanced Cricket Analytics')}</span>
 </h1>
 <p className="text-caption">
 {t('analytics_subtitle', 'Batting intent classification, bowler discipline metrics & head-to-head match-up engine')}
 </p>
 </div>

 {/* Analytics Content */}
 {loading ? (
 <div className="space-y-4" data-testid="analytics-skeleton-container">
 <AnalyticsStatsSkeleton />
 <AnalyticsStatsSkeleton />
 </div>
 ) : loadError ? (
 <div className="bg-[var(--card)] border border-[var(--border)] border-dashed text-center rounded-2xl p-12 space-y-2">
 <BarChart2 className="opacity-50 text-[var(--muted-foreground)] mx-auto w-8 h-8" />
 <h2 className="font-bold text-body">{t('analytics_load_error', 'Could Not Load Analytics')}</h2>
 <p className="text-caption">
 {t('analytics_load_error_desc', 'Your match data could not be read. Please try again.')}
 </p>
 <button
 onClick={() => { setLoading(true); setLoadAttempt((n) => n + 1); }}
 className="mt-2 px-4 min-h-[44px] rounded-full text-caption font-semibold bg-emerald-500 text-white hover:bg-emerald-600 shadow-elev2"
 >
 {t('retry', 'Retry')}
 </button>
 </div>
 ) : allBatters.size === 0 ? (
 <div className="bg-[var(--card)] border border-[var(--border)] border-dashed text-center rounded-2xl p-12 space-y-2">
 <BarChart2 className="opacity-50 text-[var(--muted-foreground)] mx-auto w-8 h-8" />
 <h2 className="font-bold text-body">{t('analytics_no_data', 'No Analytics Data Available')}</h2>
 <p className="text-caption">
 {t('analytics_no_data_desc', 'Score matches to automatically generate rich batsman profiles and head-to-head statistics.')}
 </p>
 </div>
) : (
 <div className="space-y-6">
 {/* ── BATSMAN PROFILE & INTENT ENGINE ── */}
 <div className="floating-card shadow-elev1 p-4 sm:p-5 space-y-4">
 <div className="flex justify-between flex-wrap items-center gap-3">
 <div>
 <span className="uppercase font-bold tracking-wider text-emerald-600">
 {t('analytics_batting', 'Batting Analytics')}
 </span>
 <h2 className="font-black text-card-title">{selectedPlayerName || t('analytics_select_batter', 'Select Batter')}</h2>
 {selectedPlayerName && (
 <Link
 href={playerProfileHref(resolvePlayerKey(matches, selectedPlayerName))}
 className="text-caption font-bold text-emerald-600 hover:underline"
 >
 {t('analytics_view_career_profile', 'View Career Profile')} →
 </Link>
 )}
 </div>

 <div className="w-48 sm:w-60">
 <CompactDropdown
 value={selectedPlayerName}
 onChange={setSelectedPlayerName}
 options={Array.from(allBatters).map((name) => ({ label: name, value: name }))}
 placeholder={t('analytics_select_batter', 'Select Batter')}
 searchable
 />
 </div>
 </div>

 {/* Metrics Strip */}
 <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3 num-font">
 <div className="bg-muted/50 border border-[var(--border)] p-3.5 rounded-xl">
 <span className="font-medium text-caption">{t('analytics_career_runs', 'Career Runs')}</span>
 <p className="font-black text-h2 mt-0.5">{totalRuns}</p>
 <span className="font-medium text-[var(--muted-foreground)]">({totalBalls} {t('balls', 'balls')})</span>
 </div>

 <div className="bg-muted/50 border border-[var(--border)] p-3.5 rounded-xl">
 <span className="font-medium text-caption">{t('analytics_strike_rate', 'Strike Rate')}</span>
 <p className="font-black text-h2 mt-0.5">{overallSr.toFixed(1)}</p>
 <span className="font-medium text-[var(--muted-foreground)]">{t('analytics_runs_per_100', 'runs / 100 balls')}</span>
 </div>

 <div className="bg-muted/50 border border-[var(--border)] p-3.5 rounded-xl">
 <div className="flex items-center gap-1.5">
 <img
 src="/assets/illustrations/boundary_percentage.png"
 alt=""
 aria-hidden="true"
 className="object-contain shrink-0 w-4 h-4"
 />
 <span className="font-medium text-caption">{t('analytics_boundaries', 'Boundaries')}</span>
 </div>
 <p className="font-black text-h2 mt-0.5">{totalFours + totalSixes}</p>
 <span className="font-medium truncate block text-[var(--muted-foreground)]">
 {totalFours}x4 • {totalSixes}x6
 </span>
 </div>

 <div className="bg-muted/50 border border-[var(--border)] p-3.5 rounded-xl">
 <span className="font-medium text-caption">{t('analytics_shot_control', 'Shot Control')}</span>
 <p className="font-black text-h2 mt-0.5">{shotControl.toFixed(0)}%</p>
 <span className="font-medium text-[var(--muted-foreground)]">
 {totalDots} {t('analytics_dot_balls', 'dot balls')}
 </span>
 </div>
 </div>

 {/* Intent Badge */}
 <div className="bg-gradient-to-r from-emerald-500/15 via-emerald-500/5 to-transparent border border-emerald-500/30 flex items-center justify-between relative overflow-hidden p-4 rounded-xl gap-3">
 <div className="flex items-center relative z-10 gap-3 min-w-0">
 <div className="bg-emerald-500/20 border border-emerald-500/30 flex items-center justify-center shrink-0 rounded-xl p-1.5 w-12 h-12">
 <RevealImg index={0}
 src="/assets/illustrations/batting_intent.png"
 alt=""
 aria-hidden="true"
 className="object-contain drop-shadow w-full h-full"
 />
 </div>
 <div className="min-w-0">
 <span className="font-medium block text-caption">{t('analytics_batting_style', 'Batting Style Classification')}</span>
 <h4 className="font-black dark:text-emerald-400 truncate text-body mt-0.5">
 {battingIntent} {t('analytics_intent', 'Intent')}
 </h4>
 </div>
 </div>
 <span className="hidden sm:block relative z-10 text-caption max-w-xs">
 Evaluated from strike-rate ({overallSr.toFixed(0)}), boundary conversion ({boundaryRunsPct.toFixed(0)}%), and control ({shotControl.toFixed(0)}%).
 </span>
 </div>
 </div>

 {/* ── HEAD-TO-HEAD MATCHUP ENGINE ── */}
 <div className="floating-card shadow-elev1 p-4 sm:p-5 space-y-4">
 <div className="space-y-1">
 <span className="uppercase font-bold tracking-wider text-blue-600">
 {t('analytics_h2h_encounter', 'Head-to-Head Encounter')}
 </span>
 <h2 className="font-black text-card-title">{t('analytics_matchup', 'Batter vs Bowler Matchup')}</h2>
 </div>

 <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
 <div className="space-y-1">
 <label className="font-semibold text-caption">{t('analytics_select_batter', 'Select Batter')}</label>
 <CompactDropdown
 value={selectedPlayerName}
 onChange={setSelectedPlayerName}
 options={Array.from(allBatters).map((name) => ({ label: name, value: name }))}
 placeholder={t('analytics_select_batter', 'Select Batter')}
 searchable
 />
 </div>

 <div className="space-y-1">
 <label className="font-semibold text-caption">{t('analytics_select_bowler', 'Select Bowler')}</label>
 <CompactDropdown
 value={selectedBowlerName}
 onChange={setSelectedBowlerName}
 options={Array.from(allBowlers).map((name) => ({ label: name, value: name }))}
 placeholder={t('analytics_select_bowler', 'Select Bowler')}
 searchable
 />
 </div>
 </div>

 {/* H2H Result Box */}
 <div className="bg-muted/40 border border-[var(--border)] flex items-center justify-between flex-wrap p-5 rounded-2xl gap-4 text-left">
 <div className="flex items-center gap-3 min-w-0">
 <div className="flex items-center -space-x-2 shrink-0">
 <div className="bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center bg-slate-900 rounded-xl w-10 h-10 p-1">
 <RevealImg index={1}
 src="/assets/illustrations/strike_batsman.png"
 alt=""
 aria-hidden="true"
 className="object-contain w-full h-full"
 />
 </div>
 <div className="bg-blue-500/20 border border-blue-500/40 flex items-center justify-center bg-slate-900 rounded-xl w-10 h-10 p-1">
 <RevealImg index={2}
 src="/assets/illustrations/opening_bowler.png"
 alt=""
 aria-hidden="true"
 className="object-contain w-full h-full"
 />
 </div>
 </div>
 <div className="min-w-0 text-left">
 <h4 className="font-extrabold truncate text-body">
 <Link href={playerProfileHref(resolvePlayerKey(matches, selectedPlayerName))} className="hover:text-emerald-600 hover:underline">{selectedPlayerName}</Link> <span className="text-caption">{t('analytics_vs', 'vs')}</span> <Link href={playerProfileHref(resolvePlayerKey(matches, selectedBowlerName))} className="hover:text-emerald-600 hover:underline">{selectedBowlerName}</Link>
 </h4>
 <p className="truncate text-caption mt-0.5">
 {t('analytics_across_innings', 'Across all recorded innings')}
 </p>
 </div>
 </div>

 <div className="flex items-center justify-around num-font border-t sm:border-t-0 border-[var(--border)] gap-4 pt-0">
 <div className="text-right">
 <span className="text-caption">{t('runs', 'Runs')}</span>
 <div className="font-black text-h2">{h2hRuns}</div>
 </div>

 <div className="bg-[var(--border)] w-px h-7" />

 <div className="text-right">
 <span className="text-caption">{t('analytics_balls_label', 'Balls')}</span>
 <div className="font-black text-h2">{h2hBalls}</div>
 </div>

 <div className="bg-[var(--border)] w-px h-7" />

 <div className="text-right">
 <span className="text-caption">SR</span>
 <div className="font-black text-h2">
 {strikeRate(h2hRuns, h2hBalls).toFixed(1)}
 </div>
 </div>
 </div>
 </div>
 </div>
 </div>
)}
 </div>
);
}
