'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useShellRouteParam } from '@/lib/useShellRouteParam';
import Link from 'next/link';
import {
 Trophy,
 Calendar,
 Award,
 Layers,
 BarChart2,
 CheckCircle2,
 CloudRain,
 Crown,
 Play,
 Share2,
 Download,
} from 'lucide-react';
import { FeatureHubRepository } from '@/infrastructure/storage/FeatureHubRepository';
import { MatchRepository } from '@/infrastructure/storage/MatchRepository';
import { Tournament, TournamentFixture } from '@/domain/tournament/types';
import { TournamentEngine } from '@/domain/tournament/TournamentEngine';
import { isKnockoutTournament, isLeagueTournament } from '@/domain/tournament/shared';
import { NetRunRateEngine } from '@/domain/tournament/NetRunRateEngine';
import { MvpEngine } from '@/domain/tournament/MvpEngine';
import { MatchScorecard } from '@/domain/cricket/types';
import { BowlingLimiter } from '@/domain/cricket/bowling-limiter/BowlingLimiter';
import { TeamBadgeIcon } from '@/components/common/TeamBadgeIcon';
import { ConfirmationDialog } from '@/components/overlay/ConfirmationDialog';
import { UnifiedModal } from '@/components/overlay/UnifiedModal';
import {
  generateRoundRobinFixtures,
  generateKnockoutFixtures,
  resolveSchedule,
  isPlaceholderTeam,
  type ScheduleFixture,
  type TournamentWithSchedule,
} from '@/features/tournaments/fixtures';
import { DetailsHeroSkeleton } from '@/components/common/Skeleton';
import { useLoadReveal } from '@/hooks/useLoadReveal';
import { RevealGroup, RevealItem } from '@/components/motion/Reveal';
import { BackButton } from '@/components/navigation';
import { tournamentToCsv, downloadCsv, tournamentCsvFilename } from '@/features/scoring/share/csvExport';
import { showAppToast } from '@/components/common/AppToast';
import { HoldResultButton } from '@/features/tournaments/HoldResultButton';
import { useLanguage } from '@/context/LanguageContext';
import { useAuth } from '@/context/AuthContext';
import { GroundRepository } from '@/infrastructure/storage/GroundRepository';
import {
 publishTournament,
 unpublishTournament,
} from '@/infrastructure/live/TournamentPublishService';
import {
 playerProfileHref,
 resolvePlayerKey,
} from '@/features/players/careerStats';

/**
 * F2: cheap schedule signature (id/status/winner/link/result per
 * fixture) — replaces two full JSON.stringify passes over the
 * schedule on every page load.
 */
function scheduleSignature(schedule: ScheduleFixture[]): string {
 return schedule
 .map((f) => `${f.id}:${f.status}:${f.winner ?? ''}:${f.matchId ?? ''}:${f.resultText ?? ''}`)
 .join('|');
}

export default function TournamentDetailPage() {
 const { t } = useLanguage();
 const { user } = useAuth();
 const [groundNames, setGroundNames] = useState<string[]>([]);
 // Tournament Centre Phase 4: saved squads feed the public snapshot.
 const [savedTeams, setSavedTeams] = useState<import('@/infrastructure/database/dexie-db').SavedTeam[]>([]);
 const router = useRouter();
 // Capacitor shell placeholder-param recovery (no-op on web).
 const tournamentId = useShellRouteParam('id', 1);

 const [tournament, setTournament] = useState<Tournament | null>(null);
 const [activeTab, setActiveTab] = useState<'fixtures' | 'schedule' | 'standings' | 'playoffs' | 'leaders'>('fixtures');
 const [confirmAction, setConfirmAction] = useState<'league' | 'knockout' | null>(null);
 // Tournament toss step (2026-12-22): Score Match used to launch
 // straight into opening players with home team batting hardcoded.
 // The fixture now asks toss winner + bat/bowl first, like New Match.
 const [tossFixture, setTossFixture] = useState<TournamentFixture | null>(null);
 const [tossWinnerSide, setTossWinnerSide] = useState<'home' | 'away'>('home');
 const [tossDecision, setTossDecision] = useState<'Batting' | 'Bowling'>('Batting');
 const [matches, setMatches] = useState<MatchScorecard[]>([]);
 const [loading, setLoading] = useState(true);
 const [loadError, setLoadError] = useState(false);
 // Motion system (2026-11-11): skeleton only when the load runs
 // past the hook's grace window — a fast Dexie read renders
 // plainly with no skeleton flash; after a shown skeleton the
 // content staggers in via RevealGroup/RevealItem below.
 const { showSkeleton, reveal } = useLoadReveal(loading);

 const loadTournament = useCallback(async () => {
 if (!tournamentId) return;
 // F4-03/F4-04: a rejected load must still end the loading state so
 // the page can show its not-found/error state instead of spinning.
 try {
 const [tourney, allMatches, allTeams] = await Promise.all([
 FeatureHubRepository.getTournament(tournamentId),
 MatchRepository.getAllMatches(),
 // Squad load must never break the tournament load itself.
 (async () => {
 try {
 return await FeatureHubRepository.loadTeams();
 } catch {
 return [];
 }
 })(),
 ]);
 setMatches(allMatches);
 setSavedTeams(allTeams);
 if (tourney) {
 const withSchedule = tourney as TournamentWithSchedule;
 if (withSchedule.schedule && withSchedule.schedule.length > 0) {
 const resolved = resolveSchedule(withSchedule.schedule, allMatches, tourney.id, tourney.format);
 if (scheduleSignature(resolved) !== scheduleSignature(withSchedule.schedule)) {
 const updated = { ...tourney, schedule: resolved };
 await FeatureHubRepository.saveTournament(updated as Tournament);
 setTournament(updated as Tournament);
 } else {
 setTournament(tourney);
 }
 } else {
 setTournament(tourney);
 }
 } else {
 setTournament(null);
 }
 } catch (err) {
 console.error('[TournamentDetail] Failed to load tournament:', err);
 setLoadError(true);
 }
 setLoading(false);
 }, [tournamentId]);

 useEffect(() => {
 loadTournament();
 }, [loadTournament]);

 // Tournament Centre Phase 1: venue suggestions from saved grounds.
 useEffect(() => {
 GroundRepository.getAllGrounds()
 .then((grounds) => setGroundNames(grounds.map((g) => g.name).filter(Boolean)))
 .catch(() => {});
 }, []);

 // Tournament Centre Phase 1: self-heal the public snapshot on
 // load — covers match completions recorded since the last visit
 // and publishes that failed while offline.
 useEffect(() => {
 if (tournament?.publicPage && user?.uid && matches.length >= 0 && !loading) {
 publishTournament(tournament, matches, user.uid, savedTeams);
 }
 // eslint-disable-next-line react-hooks/exhaustive-deps
 }, [tournament?.id, tournament?.publicPage, user?.uid, loading, savedTeams]);

 // F2: standings and leaderboards are expensive full-archive
 // computations — run them only for the tabs that render them.
 const needsStandings = activeTab === 'standings' || activeTab === 'playoffs';
 const standings = useMemo(() => {
 if (!tournament || !needsStandings) return [];
 return TournamentEngine.standings(tournament, matches);
 }, [tournament, matches, needsStandings]);

 const { battingLeaders, bowlingLeaders } = useMemo(() => {
 if (!tournament || activeTab !== 'leaders') return { battingLeaders: [], bowlingLeaders: [] };
 return NetRunRateEngine.generateLeaderboard(tournament.id, matches);
 }, [tournament, matches, activeTab]);

 // Phase 3.3: MVP / Player-of-the-Tournament — MoM award counts
 // over the same match set as the cap leaderboards.
 const mvpLeaders = useMemo(() => {
 if (!tournament || activeTab !== 'leaders') return [];
 return MvpEngine.generateMvpTable(tournament.id, matches);
 }, [tournament, matches, activeTab]);

 // F2: memoised match lookup and schedule partitions (previously
 // rebuilt on every render).
 const matchById = useMemo(
 () => new Map(matches.map((m) => [m.id, m])),
 [matches]
 );

 const schedule = useMemo<ScheduleFixture[]>(
 () => (tournament ? ((tournament as TournamentWithSchedule).schedule ?? []) : []),
 [tournament]
 );
 const leagueSchedule = useMemo(
 () => schedule.filter((f) => f.stage === 'LEAGUE'),
 [schedule]
 );
 const semiSchedule = useMemo(
 () => schedule.filter((f) => f.stage === 'SEMI'),
 [schedule]
 );
 const finalSchedule = useMemo(
 () => schedule.filter((f) => f.stage === 'FINAL'),
 [schedule]
 );

 // Cheap team count for the Schedule tab's top-4 gate, so that tab
 // does not need the full standings computation (standings rows are
 // seeded from tournament.teams plus any fixture-only teams).
 const standingsTeamCount = useMemo(() => {
 if (!tournament) return 0;
 const names = new Set<string>(tournament.teams);
 for (const f of tournament.fixtures) {
 names.add(f.homeTeam);
 if (f.awayTeam) names.add(f.awayTeam);
 }
 return names.size;
 }, [tournament]);

 // CSV export (improvement run): standings + leaderboards from
 // the same engine read paths this page renders.
 const handleExportCsv = () => {
 if (!tournament) return;
 downloadCsv(tournamentCsvFilename(tournament), tournamentToCsv(tournament, matches));
 showAppToast(t('share_csv_downloaded', 'Tournament data downloaded as CSV.'));
 };

 if (showSkeleton) {
   return (
     <div className="max-w-5xl xl:max-w-6xl mx-auto w-full pb-safe pb-8 py-4 sm:p-6">
       <DetailsHeroSkeleton />
     </div>
   );
 }

 if (loading) {
   // Inside the grace window: plain shell, no skeleton flash.
   return <div className="max-w-5xl xl:max-w-6xl mx-auto w-full pb-safe pb-8" />;
 }

 // F4-03: a finished load with no tournament is a dead end, not a
 // loading state — give it the same not-found treatment as matches.
 if (!tournament) {
   return (
     <div className="text-center p-12 space-y-3">
       <h2 className="font-bold text-h3">{loadError ? t('tournaments_id_load_error', 'Could Not Load This Tournament') : t('tournaments_id_not_found', 'Tournament Not Found')}</h2>
       {loadError && (
         <p className="text-caption text-[var(--muted-foreground)]">
           {t('tournaments_id_load_error_desc', 'Something went wrong while reading the tournament from this device.')}
         </p>
       )}
       <Link href="/tournaments" className="font-bold hover:underline text-emerald-600">
         {t('tournaments_id_back', 'Back to Tournaments')}
       </Link>
     </div>
   );
 }

 // Enterprise fix (2026-11-12): every tournament write on this
 // page goes through this guard. The result handlers previously
 // awaited the save bare, so a Dexie failure (quota, private
 // mode, corrupted DB) became an unhandled rejection and the
 // recorded result silently never persisted.
 const persistTournament = async (updated: Tournament): Promise<boolean> => {
 try {
 await FeatureHubRepository.saveTournament(updated);
 setTournament(updated);
 // Tournament Centre Phase 1: every tournament edit/result
 // refreshes the public snapshot while the switch is on.
 if (updated.publicPage && user?.uid) {
 publishTournament(updated, matches, user.uid, savedTeams);
 }
 return true;
 } catch (err) {
 console.error('[TournamentDetail] Failed to save tournament:', err);
 showAppToast(t('tournament_save_failed', 'Could not save. Please try again.'));
 return false;
 }
 };

 const handleRecordWinner = async (fixtureId: string, winner: string) => {
 const updated = TournamentEngine.recordWinner({
 tournament,
 fixtureId,
 winner,
 matches,
 });
 await persistTournament(updated);
 };

 const handleRecordTie = async (fixtureId: string) => {
 const updated = TournamentEngine.recordTie({
 tournament,
 fixtureId,
 matches,
 });
 await persistTournament(updated);
 };

 const handleClearResult = async (fixtureId: string) => {
 const updated = TournamentEngine.clearResult({
 tournament,
 fixtureId,
 matches,
 });
 await persistTournament(updated);
 };

 const handleRecordNoResult = async (fixtureId: string) => {
 const updated = TournamentEngine.recordNoResult({
 tournament,
 fixtureId,
 matches,
 });
 await persistTournament(updated);
 };

 // Tournament Centre Phase 1: Public Tournament Page switch.
 const handleTogglePublicPage = async () => {
 const next = !tournament.publicPage;
 // Dead-click fix (2026-12-19): signed-out ON published nothing
 // yet showed ON + a View link to an unpublished page. Block the
 // ON flip with a toast; turning OFF stays allowed.
 if (next && !user?.uid) {
 showAppToast(
 t('tc_public_page_signin', 'Sign in to publish the public page'),
 { variant: 'error' }
 );
 return;
 }
 const updated = { ...tournament, publicPage: next };
 const ok = await persistTournament(updated);
 if (!ok) return;
 if (next) {
 if (user?.uid) publishTournament(updated, matches, user.uid, savedTeams);
 } else {
 // Switch OFF deletes the public snapshot. Failure must
 // surface (2026-12-14 audit): a swallowed delete left the
 // page public while the switch showed OFF.
 unpublishTournament(tournament.id).catch(() => {
 showAppToast(
 t(
 'tc_unpublish_failed',
 'Public page could not be removed — check your connection and sign-in, then try again.'
 ),
 { variant: 'error' }
 );
 });
 }
 };

 // Tournament Centre Phase 1: per-fixture date/time/venue editor.
 const handleFixtureSchedule = async (
 fixtureId: string,
 patch: { scheduledAt?: string; venue?: string }
 ) => {
 const updated = {
 ...tournament,
 fixtures: tournament.fixtures.map((f) =>
 f.id === fixtureId ? { ...f, ...patch } : f
 ),
 };
 await persistTournament(updated);
 };

 const handleLaunchMatch = (
 fixture: TournamentFixture,
 winnerSide: 'home' | 'away',
 decision: 'Batting' | 'Bowling'
 ) => {
 const setupData = {
 teamA: fixture.homeTeam,
 teamB: fixture.awayTeam || '',
 overs: tournament.matchOvers,
 tossWinner: winnerSide === 'home' ? fixture.homeTeam : fixture.awayTeam || '',
 tossDecision: decision,
 venue: '',
  advancedSettings: {
   tournamentId: tournament.id,
   fixtureId: fixture.id,
   players: 11,
   wideBall: true,
   wideReball: true,
   wideRun: 1,
   noBall: true,
   noBallReball: true,
   noBallRun: 1,
   isManualLimitEnabled: false,
   manualOverLimit: BowlingLimiter.calculateMaxOvers(tournament.matchOvers),
   bowlingLimitMode: BowlingLimiter.resolveMode(tournament.matchOvers),
   maxOversPerBowler: BowlingLimiter.calculateMaxOvers(tournament.matchOvers),
  },
 };

 sessionStorage.setItem('pending_match_setup', JSON.stringify(setupData));
 router.push('/matches/opening-players');
 };

 // ── Schedule (feature layer): round-robin + top-4 bracket ──
 // (schedule, its stage partitions and matchById are memoised
 // with the other derived data above — F2.)

 const persistSchedule = async (next: ScheduleFixture[]) => {
 const updated = { ...tournament, schedule: next };
 await persistTournament(updated as Tournament);
 };

 const buildLeagueSchedule = async () => {
 const fresh = generateRoundRobinFixtures(tournament.teams, {
 idPrefix: `sched-${tournament.id}`,
 meetings: tournament.leagueMeetings,
 });
 await persistSchedule([
 ...fresh,
 ...schedule.filter((f) => f.stage !== 'LEAGUE'),
 ]);
 };

 const buildKnockoutSchedule = async () => {
 // WAVE T: a league's knockout stage is the IPL Playoffs — the
 // schedule bracket is never generated for a league tournament.
 if (isLeagueTournament(tournament)) return;
 // F2: standings are not computed while the Schedule tab is
 // active — compute the top four on demand for this action.
 const topFour = TournamentEngine.standings(tournament, matches)
 .slice(0, 4)
 .map((row) => row.team);
 const maxLeagueRound = leagueSchedule.reduce(
 (max, f) => Math.max(max, f.round),
 0
 );
 const fresh = generateKnockoutFixtures(topFour, {
 idPrefix: `sched-${tournament.id}`,
 startRound: maxLeagueRound + 1,
 });
 await persistSchedule([
 ...schedule.filter((f) => f.stage === 'LEAGUE'),
 ...fresh,
 ]);
 };

 const handleGenerateLeague = () => {
 if (leagueSchedule.length > 0) setConfirmAction('league');
 else void buildLeagueSchedule();
 };

 const handleGenerateKnockout = () => {
 if (semiSchedule.length > 0 || finalSchedule.length > 0) {
 setConfirmAction('knockout');
 } else {
 void buildKnockoutSchedule();
 }
 };

 const fixtureScoreLine = (fixture: ScheduleFixture): string | null => {
 if (!fixture.matchId) return null;
 const m = matchById.get(fixture.matchId);
 if (!m) return null;
 if (m.status === 'COMPLETED') return fixture.resultText || m.result || 'Completed';
 const inn1 = m.firstInnings;
 const inn2 = m.secondInnings;
 if (!inn1) return 'Match in progress';
 const line1 = `${inn1.team} ${inn1.totalRuns}/${inn1.totalWickets}`;
 return inn2
 ? `${line1} \u2022 ${inn2.team} ${inn2.totalRuns}/${inn2.totalWickets}`
 : `${line1} \u2022 innings break`;
 };

 const playoffFixtures = tournament.fixtures.filter((f) => f.stage !== 'league' && f.stage !== 'knockout');

 return (
 <div className="max-w-5xl xl:max-w-6xl mx-auto space-y-4 sm:space-y-5 w-full pb-safe pb-8">
 {/* ── COMPACT INLINE iOS HEADER ── */}
 <div className="flex items-center justify-between gap-2 min-w-0 py-0.5">
 <div className="flex items-center gap-2 min-w-0">
 <BackButton
 fallbackUrl="/tournaments"
 showLabel={false}
 className="bg-tourney-navy hover:bg-tourney-navy-deep rounded-full shadow-elev1 [&_svg]:text-white"
 title={t('tournaments_id_back', 'Back to Tournaments')}
 size="sm"
 />
 <h2 className="font-extrabold text-base sm:text-lg text-tourney-navy dark:text-white tracking-tight truncate leading-none">
 {t('tournaments_id_details', 'Tournament Details')}
 </h2>
 </div>

 <div className="flex items-center gap-2 shrink-0">
 <button
 type="button"
 onClick={handleExportCsv}
 className="inline-flex items-center gap-2 bg-transparent text-tourney-navy dark:text-white font-bold uppercase tracking-wider px-3 py-1 rounded-full text-caption border border-tourney-navy/30 dark:border-white/30 hover:bg-tourney-navy/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
 >
 <Download className="w-3.5 h-3.5" />
 {t('export_csv', 'Export CSV')}
 </button>
 <span className="bg-tourney-gold text-tourney-navy font-extrabold uppercase tracking-wider px-3 py-1 rounded-full text-caption">
 {tournament.format}
 </span>
 </div>
 </div>

 <RevealGroup reveal={reveal} className="space-y-4 sm:space-y-5">
 {/* Hero Banner + docked tab window (Refined Hero, TAIMUR 2026-11-11) */}
 <RevealItem>
 <div className="relative">
 <div className="relative overflow-hidden bg-tourney-navy shadow-elev3 rounded-3xl text-white space-y-3 px-6 pt-6 pb-11 sm:px-8 sm:pt-8 sm:pb-12">
 <div className="relative flex items-center justify-between gap-4">
 <div className="flex items-center gap-4 min-w-0">
 <div className="w-11 h-11 rounded-full border-2 border-tourney-gold/70 flex items-center justify-center shrink-0">
 <Trophy className="w-5 h-5 text-tourney-gold" />
 </div>
 <h1 className="font-black tracking-tight text-h1 truncate">{tournament.name}</h1>
 </div>

 <div className="flex items-center gap-3 sm:gap-4 shrink-0">
 <div className="text-center">
 <p className="text-xs font-bold uppercase tracking-wider text-white/60 leading-none">{t('tournaments_teams_suffix', 'Teams')}</p>
 <p className="text-xl sm:text-2xl font-black leading-none mt-1.5 num-font">{tournament.teams.length}</p>
 </div>
 <div className="w-px self-stretch bg-white/15" />
 <div className="text-center">
 <p className="text-xs font-bold uppercase tracking-wider text-white/60 leading-none">{t('overs', 'Overs')}</p>
 <p className="text-xl sm:text-2xl font-black leading-none mt-1.5 num-font">{tournament.matchOvers}</p>
 </div>
 <div className="w-px self-stretch bg-white/15" />
 <div className="text-center">
 <p className="text-xs font-bold uppercase tracking-wider text-white/60 leading-none">{t('tournaments_id_fixtures', 'Fixtures')}</p>
 <p className="text-xl sm:text-2xl font-black leading-none mt-1.5 num-font">{tournament.fixtures.length}</p>
 </div>
 </div>
 </div>

 {tournament.champion && (
 <div className="bg-tourney-gold/15 border border-tourney-gold/40 flex items-center p-3 rounded-2xl gap-3">
 <Award className="shrink-0 text-tourney-gold w-8 h-8" />
 <div>
 <span className="uppercase font-bold text-tourney-gold">{t('tournaments_id_champion', 'Tournament Champion')}</span>
 <p className="font-black text-card-title">{tournament.champion}</p>
 </div>
 </div>
)}
 </div>

 {/* Tabs — docked window under the hero */}
 <div className="relative z-10 mx-2 sm:mx-3 -mt-8 flex gap-1 overflow-x-auto no-scrollbar rounded-2xl border border-[var(--border)] border-t-[3px] border-t-tourney-gold bg-[var(--card)] p-1.5 shadow-elev2">
 <button
 onClick={() => setActiveTab('fixtures')}
 className={`flex-1 shrink-0 whitespace-nowrap rounded-xl px-2 min-h-[38px] text-sm sm:text-caption font-bold leading-none flex items-center justify-center transition-all active:scale-[0.98] ${
 activeTab === 'fixtures'
 ? 'bg-tourney-navy text-white ring-1 ring-tourney-gold/70 shadow-elev1'
 : 'text-tourney-navy dark:text-slate-200 hover:bg-tourney-navy/5 dark:hover:bg-white/10'
 }`}
 >
 {t('tournaments_id_fixtures', 'Fixtures')} ({tournament.fixtures.length})
 </button>

 <button
 onClick={() => setActiveTab('schedule')}
 className={`flex-1 shrink-0 whitespace-nowrap rounded-xl px-2 min-h-[38px] text-sm sm:text-caption font-bold leading-none flex items-center justify-center transition-all active:scale-[0.98] ${
 activeTab === 'schedule'
 ? 'bg-tourney-navy text-white ring-1 ring-tourney-gold/70 shadow-elev1'
 : 'text-tourney-navy dark:text-slate-200 hover:bg-tourney-navy/5 dark:hover:bg-white/10'
 }`}
 >
 {t('tournaments_id_schedule', 'Schedule & Bracket')}
 </button>

 {isLeagueTournament(tournament) && (
 <button
 onClick={() => setActiveTab('standings')}
 className={`flex-1 shrink-0 whitespace-nowrap rounded-xl px-2 min-h-[38px] text-sm sm:text-caption font-bold leading-none flex items-center justify-center transition-all active:scale-[0.98] ${
 activeTab === 'standings'
 ? 'bg-tourney-navy text-white ring-1 ring-tourney-gold/70 shadow-elev1'
 : 'text-tourney-navy dark:text-slate-200 hover:bg-tourney-navy/5 dark:hover:bg-white/10'
 }`}
 >
 {t('tournaments_id_points_table', 'Points Table')}
 </button>
)}

 {isLeagueTournament(tournament) && tournament.teams.length >= 4 && (
 <button
 onClick={() => setActiveTab('playoffs')}
 className={`flex-1 shrink-0 whitespace-nowrap rounded-xl px-2 min-h-[38px] text-sm sm:text-caption font-bold leading-none flex items-center justify-center transition-all active:scale-[0.98] ${
 activeTab === 'playoffs'
 ? 'bg-tourney-navy text-white ring-1 ring-tourney-gold/70 shadow-elev1'
 : 'text-tourney-navy dark:text-slate-200 hover:bg-tourney-navy/5 dark:hover:bg-white/10'
 }`}
 >
 {t('tournaments_id_playoffs', 'IPL Playoffs')}
 </button>
)}

 <button
 onClick={() => setActiveTab('leaders')}
 className={`flex-1 shrink-0 whitespace-nowrap rounded-xl px-2 min-h-[38px] text-sm sm:text-caption font-bold leading-none flex items-center justify-center transition-all active:scale-[0.98] ${
 activeTab === 'leaders'
 ? 'bg-tourney-navy text-white ring-1 ring-tourney-gold/70 shadow-elev1'
 : 'text-tourney-navy dark:text-slate-200 hover:bg-tourney-navy/5 dark:hover:bg-white/10'
 }`}
 >
 {t('tournaments_id_leaderboards', 'Leaderboards')}
 </button>
 </div>
 </div>
 </RevealItem>

 {/* Tournament Centre Phase 1: Public Tournament Page switch */}
 <div className="bg-[var(--card)] border border-[var(--border)] shadow-elev1 rounded-2xl p-4">
 <div className="flex items-center gap-3">
 <div className="min-w-0 flex-1">
 <p className="text-md font-extrabold leading-tight text-[var(--foreground)]">
 {t('tc_public_page', 'Public Tournament Page')}
 </p>
 <p className="text-sm font-semibold leading-tight text-[var(--muted-foreground)] pt-0.5">
 {tournament.publicPage
 ? t('tc_public_page_on_desc', 'Anyone with the link can see fixtures, results, points table and stats — no login needed')
 : t('tc_public_page_off_desc', 'Turn on to publish fixtures, results, points table and stats for spectators')}
 </p>
 {!user?.uid && (
 <p className="text-sm font-bold leading-tight text-amber-600 dark:text-amber-400 pt-1">
 {t('tc_public_page_signin', 'Sign in to publish the public page')}
 </p>
 )}
 {tournament.publicPage && user?.uid && (
 <Link
 href={`/live/tournament/${encodeURIComponent(tournament.id)}`}
 className="inline-block pt-1.5 text-sm font-extrabold text-emerald-600 dark:text-emerald-400 hover:underline"
 >
 {t('tc_public_page_link', 'View public page')} ›
 </Link>
 )}
 </div>
 <button
 type="button"
 role="switch"
 aria-checked={!!tournament.publicPage}
 data-testid="public-page-toggle"
 onClick={handleTogglePublicPage}
 aria-disabled={!user?.uid && !tournament.publicPage}
 className={`shrink-0 rounded-full px-3.5 py-2 text-base font-extrabold tracking-wide transition-all active:scale-95 ${!user?.uid && !tournament.publicPage ? 'opacity-50' : ''} ${
 tournament.publicPage
 ? 'bg-[var(--primary)] text-[var(--primary-foreground)] shadow-[0_6px_16px_rgba(5,150,105,0.3)]'
 : 'bg-[var(--muted)] text-[var(--muted-foreground)] border border-[var(--border)]'
 }`}
 >
 {tournament.publicPage ? 'ON' : 'OFF'}
 </button>
 </div>
 </div>

 <datalist id="tc-ground-names">
 {groundNames.map((name) => (
 <option key={name} value={name} />
 ))}
 </datalist>

 {/* Tab 1: Fixtures */}
 {activeTab === 'fixtures' && (
 <div className="space-y-3">
 {tournament.fixtures.map((fixture, idx) => {
 const isBye = !fixture.awayTeam;
 const isNoResult = fixture.resultType === 'NO_RESULT';
 const isComplete = !!fixture.winner || fixture.isTie || isNoResult;
 const FixtureWrap = idx < 7 ? RevealItem : React.Fragment;

 return (
 <FixtureWrap key={fixture.id}>
 <div
 className="bg-[var(--card)] border border-[var(--border)] shadow-elev1 rounded-2xl overflow-hidden"
 >
 {/* Matchday Navy strip — TAIMUR picked style (1), 2026-11-11 */}
 <div className="bg-tourney-navy px-4 py-2 flex items-center justify-between gap-2 border-b-[3px] border-tourney-gold">
 <span className="font-bold uppercase tracking-wider text-sm text-tourney-gold">
 {t('tournaments_id_match', 'Match')} {idx + 1} • {t('tournaments_id_round', 'Round')} {fixture.round} • {fixture.stage}
 </span>
 {fixture.isTie && (
 <span className="bg-tourney-gold text-tourney-navy font-extrabold py-0.5 rounded-full text-caption px-2 shrink-0">
 {t('tournaments_id_tied', 'TIED')}
 </span>
)}
 {isNoResult && (
 <span className="bg-white/15 text-white font-extrabold py-0.5 rounded-full text-caption px-2 shrink-0">
 {t('tournaments_id_no_result', 'No Result')}
 </span>
)}
 </div>

 <div className="flex flex-col md:flex-row md:items-center gap-4 p-4">
 <div className="min-w-0 flex-1 space-y-1">

 <div className="flex items-center flex-wrap gap-2">
 <div className="flex items-center font-extrabold tracking-tight gap-2 text-card-title">
 <TeamBadgeIcon type="home" size="xs" />
 <span>{fixture.homeTeam}</span>
 </div>
 <span className="font-bold text-caption">{t('analytics_vs', 'vs')}</span>
 <div className="flex items-center font-extrabold tracking-tight gap-2 text-card-title">
 <TeamBadgeIcon type="away" size="xs" />
 <span>{fixture.awayTeam || t('tournaments_id_bye', 'BYE')}</span>
 </div>
 </div>

 {fixture.winner && (
 <p className="flex items-center gap-2 font-bold text-caption text-tourney-navy dark:text-white pt-1">
 <Trophy className="w-3.5 h-3.5 text-amber-500 shrink-0" />
 <span>{t('tournaments_id_winner', 'Winner:')} {fixture.winner}</span>
 </p>
)}

 {/* Tournament Centre Phase 1: date/time/venue for the
     public fixtures list (optional; old fixtures unaffected) */}
 <div className="pt-2">
 <p className="text-sm font-bold text-[var(--muted-foreground)]">
 {t('tc_fixture_schedule', 'Date, time & venue')}
 </p>
 <div className="flex flex-wrap gap-2 pt-1">
 <input
 type="datetime-local"
 aria-label={t('tc_fixture_schedule', 'Date, time & venue')}
 value={fixture.scheduledAt && Number.isFinite(Date.parse(fixture.scheduledAt)) ? new Date(new Date(fixture.scheduledAt).getTime() - new Date(fixture.scheduledAt).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ''}
 onChange={(e) =>
 handleFixtureSchedule(fixture.id, {
 scheduledAt: e.target.value ? new Date(e.target.value).toISOString() : undefined,
 })
 }
 className="min-h-[44px] rounded-xl border border-[var(--input-border)] bg-[var(--card)] px-3 text-sm font-semibold text-[var(--foreground)] focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
 />
 <input
 type="text"
 list="tc-ground-names"
 aria-label={t('tc_fixture_venue_placeholder', 'Venue / ground name')}
 placeholder={t('tc_fixture_venue_placeholder', 'Venue / ground name')}
 defaultValue={fixture.venue ?? ''}
 onBlur={(e) =>
 handleFixtureSchedule(fixture.id, { venue: e.target.value.trim() || undefined })
 }
 className="min-h-[44px] flex-1 min-w-[140px] rounded-xl border border-[var(--input-border)] bg-[var(--card)] px-3 text-sm font-semibold text-[var(--foreground)] focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
 />
 </div>
 </div>
 </div>

 {!isBye && (
 <div className="flex flex-col shrink-0 w-full md:w-[340px] gap-2">
 {/* Launch Live Match — only while the fixture is undecided.
     Once a result stands (winner or tie), the CTA gives way to
     a completed status: a decided match is not launched again.
     Clearing the result below restores Score Match. */}
 {isComplete ? (
 <>
 <div className="flex items-center justify-center gap-2 min-h-[40px] py-2 px-3.5 rounded-xl bg-[var(--muted)] border border-[var(--border)] text-[var(--muted-foreground)] font-bold text-caption w-full">
 {isNoResult ? (
 <>
 <CloudRain className="w-4 h-4 shrink-0" />
 <span>{t('tournaments_id_no_result', 'No Result')}</span>
 </>
 ) : (
 <>
 <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
 <span>{t('tournaments_id_match_completed', 'Match Completed')}</span>
 </>
 )}
 </div>
 {fixture.matchId && (
 <Link
 href={`/matches/center/${fixture.matchId}`}
 className="flex items-center justify-center gap-2 min-h-[40px] py-2 px-3.5 rounded-xl bg-tourney-navy hover:bg-tourney-navy-deep text-white font-bold text-caption w-full active:scale-[0.98] transition-all"
 >
 {t('schedule_view_match', 'View Match')}
 </Link>
 )}
 </>
 ) : fixture.matchId && matchById.get(fixture.matchId)?.status !== 'COMPLETED' ? (
 <Link
 href={`/matches/score/${fixture.matchId}`}
 className="bg-tourney-navy hover:bg-tourney-navy-deep text-white font-bold flex items-center justify-center active:scale-[0.98] transition-all px-3.5 rounded-xl text-caption gap-2 min-h-[40px] py-2 shadow-[0_10px_24px_-10px_rgba(24,24,104,0.55)] w-full dark:ring-1 dark:ring-white/20"
 >
 <Play className="fill-current shrink-0 w-3.5 h-3.5" />
 <span>{t('panel_resume_scoring', 'Resume Scoring')}</span>
 </Link>
 ) : (
 <button
 onClick={() => {
 setTossWinnerSide('home');
 setTossDecision('Batting');
 setTossFixture(fixture);
 }}
 className="bg-tourney-navy hover:bg-tourney-navy-deep text-white font-bold flex items-center justify-center active:scale-[0.98] transition-all px-3.5 rounded-xl text-caption gap-2 min-h-[40px] py-2 shadow-[0_10px_24px_-10px_rgba(24,24,104,0.55)] w-full dark:ring-1 dark:ring-white/20"
 >
 <Play className="fill-current shrink-0 w-3.5 h-3.5" />
 <span>{t('tournaments_id_score_match', 'Score Match')}</span>
 </button>
 )}

 {/* Manual result — hold to confirm (TAIMUR, 2026-11-11).
     The old tap-to-set row overflowed the card (Tie hung
     outside it) and a stray tap locked a result in with no
     way back. Now a tap does nothing: hold 3s to set, hold
     the set result 5s to clear it; a round timer ring on
     the button shows the hold filling. */}
 <div className="grid gap-2 grid-cols-[1fr_1fr_64px] w-full">
 <HoldResultButton
 duration={fixture.winner === fixture.homeTeam ? 5000 : 3000}
 onComplete={() =>
 fixture.winner === fixture.homeTeam
 ? handleClearResult(fixture.id)
 : handleRecordWinner(fixture.id, fixture.homeTeam)
 }
 tone={fixture.winner === fixture.homeTeam ? 'red' : 'gold'}
 className={`px-2 py-2 rounded-lg border text-sm font-bold min-h-[44px] transition-colors text-center ${
 fixture.winner === fixture.homeTeam
 ? 'bg-tourney-navy text-white border-tourney-navy shadow-elev2'
 : 'bg-[var(--card)] text-tourney-navy dark:text-slate-100 border-tourney-navy/25 hover:border-tourney-navy/60 shadow-elev1'
 }`}
 title={`${fixture.homeTeam} ${t('tournaments_id_won', 'Won')}`}
 >
 {fixture.homeTeam} {t('tournaments_id_won', 'Won')}
 </HoldResultButton>

 {fixture.awayTeam ? (
 <HoldResultButton
 duration={fixture.winner === fixture.awayTeam ? 5000 : 3000}
 onComplete={() =>
 fixture.winner === fixture.awayTeam
 ? handleClearResult(fixture.id)
 : handleRecordWinner(fixture.id, fixture.awayTeam!)
 }
 tone={fixture.winner === fixture.awayTeam ? 'red' : 'gold'}
 className={`px-2 py-2 rounded-lg border text-sm font-bold min-h-[44px] transition-colors text-center ${
 fixture.winner === fixture.awayTeam
 ? 'bg-tourney-navy text-white border-tourney-navy shadow-elev2'
 : 'bg-[var(--card)] text-tourney-navy dark:text-slate-100 border-tourney-navy/25 hover:border-tourney-navy/60 shadow-elev1'
 }`}
 title={`${fixture.awayTeam} ${t('tournaments_id_won', 'Won')}`}
 >
 {fixture.awayTeam} {t('tournaments_id_won', 'Won')}
 </HoldResultButton>
) : (
 <div />
)}

 <HoldResultButton
 duration={fixture.isTie ? 5000 : 3000}
 onComplete={() =>
 fixture.isTie
 ? handleClearResult(fixture.id)
 : handleRecordTie(fixture.id)
 }
 tone={fixture.isTie ? 'red' : 'gold'}
 className={`px-2 py-2 rounded-lg border text-sm font-bold min-h-[44px] transition-colors text-center ${
 fixture.isTie
 ? 'bg-tourney-gold text-tourney-navy border-tourney-gold shadow-elev2'
 : 'bg-[var(--card)] text-tourney-navy dark:text-amber-200 border-tourney-gold/70 hover:border-tourney-gold shadow-elev1'
 }`}
 title={t('tournaments_id_tie', 'Tie')}
 >
 {t('tournaments_id_tie', 'Tie')}
 </HoldResultButton>
 </div>
 <p className="text-sm leading-tight text-center text-[var(--muted-foreground)]">
 {t('tournaments_id_hold_hint', 'Hold 3s to set a result · hold the set result 5s to clear it')}
 </p>
 <HoldResultButton
 duration={isNoResult ? 5000 : 3000}
 onComplete={() =>
 isNoResult
 ? handleClearResult(fixture.id)
 : handleRecordNoResult(fixture.id)
 }
 tone={isNoResult ? 'red' : 'gold'}
 className={`w-full px-2 py-1.5 rounded-lg border border-dashed text-sm font-bold min-h-[36px] transition-colors text-center ${
 isNoResult
 ? 'bg-[var(--muted)] text-[var(--foreground)] border-[var(--border)]'
 : 'bg-transparent text-[var(--muted-foreground)] border-[var(--border)] hover:text-[var(--foreground)]'
 }`}
 title={t('tournaments_id_no_result', 'No Result')}
 >
 {t('tournaments_id_no_result', 'No Result')}
 </HoldResultButton>
 {fixture.isTie && (isKnockoutTournament(tournament) || fixture.stage !== 'league') && (
 <p className="text-sm leading-tight text-center font-semibold text-amber-600 dark:text-amber-400">
 {t('tournaments_id_tie_blocks', 'A tie blocks the bracket — clear it (hold Tie 5s), then set a winner.')}
 </p>
 )}
 </div>
)}
 </div>
 </div>
 </FixtureWrap>
);
 })}
 </div>
)}

 {/* Tab: Schedule & Bracket (feature fixtures) */}
 {activeTab === 'schedule' && (
 <div className="space-y-5">
 <div className="flex flex-wrap items-center gap-2">
 <button
 onClick={handleGenerateLeague}
 className="bg-tourney-navy hover:bg-tourney-navy-deep text-white font-bold px-4 rounded-xl text-caption min-h-[40px] py-2 active:scale-[0.98] transition-all shadow-[0_10px_24px_-10px_rgba(24,24,104,0.55)]"
 >
 {leagueSchedule.length > 0 ? t('schedule_regenerate_rr', 'Regenerate Round-Robin') : t('schedule_generate_rr', 'Generate Round-Robin Fixtures')}
 </button>
 {!isLeagueTournament(tournament) && (
 <button
 onClick={handleGenerateKnockout}
 disabled={standingsTeamCount < 4}
 className="bg-[var(--card)] border border-tourney-navy/30 dark:border-white/30 text-tourney-navy dark:text-white hover:bg-tourney-navy/5 dark:hover:bg-white/10 font-bold px-4 rounded-xl text-caption min-h-[40px] py-2 disabled:opacity-50 active:scale-[0.98] transition-all shadow-elev1"
 >
 {t('schedule_generate_knockout', 'Generate Knockout Bracket (Top 4)')}
 </button>
 )}
 {!isLeagueTournament(tournament) && standingsTeamCount < 4 && (
 <span className="text-caption text-[var(--muted-foreground)]">
 {t('schedule_knockout_needs_4', 'Knockout bracket needs at least 4 teams.')}
 </span>
 )}
 </div>

 {isLeagueTournament(tournament) && (
 <p className="text-caption text-[var(--muted-foreground)]">
 {t('schedule_league_playoffs_note', 'League rounds only — this league\'s knockout stage is the IPL Playoffs.')}
 </p>
 )}
 {schedule.length === 0 && (
 <p className="italic text-[var(--muted-foreground)] text-body-small">
 {isLeagueTournament(tournament)
 ? t('schedule_empty_league', 'No schedule generated yet. Generate round-robin fixtures to plan every league match by round. Played matches are linked automatically when their pairing matches.')
 : t('schedule_empty', 'No schedule generated yet. Generate round-robin fixtures to plan every league match by round, and a top-4 knockout bracket when you are ready. Played matches are linked automatically when their pairing matches.')}
 </p>
 )}

 {leagueSchedule.length > 0 && (
 <div className="space-y-4">
 {Array.from(new Set(leagueSchedule.map((f) => f.round)))
 .sort((a, b) => a - b)
 .map((round) => (
 <div key={round} className="space-y-2">
 <div className="flex items-center gap-2">
 <span className="w-6 h-[3px] rounded-full bg-tourney-gold shrink-0" />
 <h3 className="font-black uppercase tracking-wider text-caption text-tourney-navy dark:text-white">
 {t('schedule_round', 'Round')} {round}
 </h3>
 </div>
 {leagueSchedule
 .filter((f) => f.round === round)
 .map((fixture) => {
 const scoreLine = fixtureScoreLine(fixture);
 return (
 <div
 key={fixture.id}
 role={fixture.matchId ? 'button' : undefined}
 tabIndex={fixture.matchId ? 0 : undefined}
 onClick={(e) => {
 if (!fixture.matchId) return;
 if ((e.target as HTMLElement).closest('a, button')) return;
 router.push(`/matches/center/${fixture.matchId}`);
 }}
 onKeyDown={(e) => {
 if (!fixture.matchId || e.currentTarget !== e.target) return;
 if (e.key === 'Enter' || e.key === ' ') {
 e.preventDefault();
 router.push(`/matches/center/${fixture.matchId}`);
 }
 }}
 className={`bg-[var(--card)] border border-[var(--border)] shadow-elev1 flex justify-between flex-wrap items-center p-4 rounded-2xl gap-3 ${fixture.matchId ? 'cursor-pointer' : ''}`}
 >
 <div className="min-w-0 space-y-0.5">
 <p className="font-extrabold tracking-tight text-body-small">
 {fixture.homeTeam}
 <span className="font-bold text-caption text-[var(--muted-foreground)]"> vs </span>
 {fixture.awayTeam || t('schedule_bye', 'BYE')}
 </p>
 {scoreLine && (
 <p className="text-caption text-[var(--muted-foreground)]">{scoreLine}</p>
 )}
 {fixture.winner && (
 <p className="flex items-center gap-2 font-bold text-caption text-tourney-navy dark:text-white">
 <Trophy className="w-3.5 h-3.5 text-amber-500 shrink-0" />
 <span>{t('tournaments_id_winner', 'Winner:')} {fixture.winner}</span>
 </p>
 )}
 </div>
 <div className="flex items-center gap-2 shrink-0">
 {fixture.awayTeam && (
 <span
 className={`font-extrabold uppercase py-0.5 rounded-full text-caption px-2 ${
 fixture.status === 'COMPLETED'
 ? 'bg-tourney-navy/10 text-tourney-navy dark:bg-white/10 dark:text-slate-200'
 : 'bg-[var(--muted)] text-[var(--muted-foreground)]'
 }`}
 >
 {fixture.status === 'COMPLETED' ? t('schedule_completed', 'Completed') : t('schedule_scheduled', 'Scheduled')}
 </span>
 )}
 {fixture.matchId && (
 <Link
 href={`/matches/center/${fixture.matchId}`}
 className="font-bold text-tourney-navy dark:text-white hover:underline text-caption"
 >
 {t('schedule_view_match', 'View Match')}
 </Link>
 )}
 </div>
 </div>
 );
 })}
 </div>
 ))}
 </div>
 )}

 {isLeagueTournament(tournament) && (semiSchedule.length > 0 || finalSchedule.length > 0) && (
 <div className="space-y-3">
 <div className="flex items-center gap-2">
 <span className="w-6 h-[3px] rounded-full bg-tourney-gold shrink-0" />
 <h3 className="font-black uppercase tracking-wider text-caption text-tourney-navy dark:text-white">
 {t('schedule_legacy_knockouts', 'Legacy Knockout Results')}
 </h3>
 </div>
 <p className="text-caption text-[var(--muted-foreground)]">
 {t('schedule_legacy_knockouts_note', 'Results recorded under the old schedule bracket, kept as the historical record. League knockouts now run through the IPL Playoffs.')}
 </p>
 {[...semiSchedule, ...finalSchedule].map((fixture) => {
 const scoreLine = fixtureScoreLine(fixture);
 return (
 <div
 key={fixture.id}
 role={fixture.matchId ? 'button' : undefined}
 tabIndex={fixture.matchId ? 0 : undefined}
 onClick={(e) => {
 if (!fixture.matchId) return;
 if ((e.target as HTMLElement).closest('a, button')) return;
 router.push(`/matches/center/${fixture.matchId}`);
 }}
 onKeyDown={(e) => {
 if (!fixture.matchId || e.currentTarget !== e.target) return;
 if (e.key === 'Enter' || e.key === ' ') {
 e.preventDefault();
 router.push(`/matches/center/${fixture.matchId}`);
 }
 }}
 className={`bg-[var(--card)] border border-[var(--border)] shadow-elev1 flex justify-between flex-wrap items-center p-4 rounded-2xl gap-3 ${fixture.matchId ? 'cursor-pointer' : ''}`}
 >
 <div className="min-w-0 space-y-0.5">
 <p className="font-extrabold tracking-tight text-body-small">
 {fixture.homeTeam}
 <span className="font-bold text-caption text-[var(--muted-foreground)]"> vs </span>
 {fixture.awayTeam || t('schedule_tbd', 'TBD')}
 </p>
 {scoreLine && (
 <p className="text-caption text-[var(--muted-foreground)]">{scoreLine}</p>
 )}
 {fixture.winner && (
 <p className="flex items-center gap-2 font-bold text-caption text-tourney-navy dark:text-white">
 <Trophy className="w-3.5 h-3.5 text-amber-500 shrink-0" />
 <span>{t('tournaments_id_winner', 'Winner:')} {fixture.winner}</span>
 </p>
 )}
 </div>
 <div className="flex items-center gap-2 shrink-0">
 <span className="font-extrabold uppercase py-0.5 rounded-full text-caption px-2 bg-[var(--muted)] text-[var(--muted-foreground)]">
 {fixture.stage === 'SEMI' ? t('schedule_semi_final', 'Semi-Final') : t('schedule_final', 'Final')}
 </span>
 {fixture.matchId && (
 <Link
 href={`/matches/center/${fixture.matchId}`}
 className="font-bold text-tourney-navy dark:text-white hover:underline text-caption"
 >
 {t('schedule_view_match', 'View Match')}
 </Link>
 )}
 </div>
 </div>
 );
 })}
 </div>
 )}

 {!isLeagueTournament(tournament) && (semiSchedule.length > 0 || finalSchedule.length > 0) && (
 <div className="space-y-3">
 <div className="flex items-center gap-2">
 <span className="w-6 h-[3px] rounded-full bg-tourney-gold shrink-0" />
 <h3 className="font-black uppercase tracking-wider text-caption text-tourney-navy dark:text-white">
 {t('schedule_knockout_bracket', 'Knockout Bracket')}
 </h3>
 </div>
 <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
 <div className="space-y-3">
 <p className="font-bold text-caption uppercase tracking-wider text-tourney-navy dark:text-white">{t('schedule_semi_finals', 'Semi-Finals')}</p>
 {semiSchedule.map((fixture, i) => {
 const scoreLine = fixtureScoreLine(fixture);
 return (
 <div
 key={fixture.id}
 role={fixture.matchId ? 'button' : undefined}
 tabIndex={fixture.matchId ? 0 : undefined}
 onClick={(e) => {
 if (!fixture.matchId) return;
 if ((e.target as HTMLElement).closest('a, button')) return;
 router.push(`/matches/center/${fixture.matchId}`);
 }}
 onKeyDown={(e) => {
 if (!fixture.matchId || e.currentTarget !== e.target) return;
 if (e.key === 'Enter' || e.key === ' ') {
 e.preventDefault();
 router.push(`/matches/center/${fixture.matchId}`);
 }
 }}
 className={`bg-[var(--card)] border border-[var(--border)] shadow-elev1 rounded-2xl overflow-hidden ${fixture.matchId ? 'cursor-pointer' : ''}`}
 >
 <div className="bg-tourney-navy px-4 py-1.5 border-b-[3px] border-tourney-gold">
 <span className="text-sm font-bold uppercase tracking-wider text-tourney-gold">
 {t('schedule_semi_final', 'Semi-Final')} {i + 1}
 </span>
 </div>
 <div className="p-4 space-y-1">
 <p className="font-black text-body-small">
 {fixture.homeTeam} vs {fixture.awayTeam || t('schedule_tbd', 'TBD')}
 </p>
 {scoreLine && <p className="text-caption text-[var(--muted-foreground)]">{scoreLine}</p>}
 {fixture.winner && (
 <p className="flex items-center gap-2 font-bold text-caption text-tourney-navy dark:text-white">
 <Trophy className="w-3.5 h-3.5 text-amber-500 shrink-0" />
 <span>{t('tournaments_id_winner', 'Winner:')} {fixture.winner}</span>
 </p>
 )}
 {fixture.matchId && (
 <Link href={`/matches/center/${fixture.matchId}`} className="font-bold text-tourney-navy dark:text-white hover:underline text-caption">
 {t('schedule_view_match', 'View Match')}
 </Link>
 )}
 </div>
 </div>
 );
 })}
 </div>
 <div className="space-y-3">
 <p className="font-bold text-caption uppercase tracking-wider text-tourney-navy dark:text-white">{t('schedule_final', 'Final')}</p>
 {finalSchedule.map((fixture) => {
 const scoreLine = fixtureScoreLine(fixture);
 const undecided = isPlaceholderTeam(fixture.homeTeam) || isPlaceholderTeam(fixture.awayTeam);
 return (
 <div
 key={fixture.id}
 role={fixture.matchId ? 'button' : undefined}
 tabIndex={fixture.matchId ? 0 : undefined}
 onClick={(e) => {
 if (!fixture.matchId) return;
 if ((e.target as HTMLElement).closest('a, button')) return;
 router.push(`/matches/center/${fixture.matchId}`);
 }}
 onKeyDown={(e) => {
 if (!fixture.matchId || e.currentTarget !== e.target) return;
 if (e.key === 'Enter' || e.key === ' ') {
 e.preventDefault();
 router.push(`/matches/center/${fixture.matchId}`);
 }
 }}
 className={`bg-[var(--card)] border border-tourney-gold/60 shadow-elev1 rounded-2xl overflow-hidden ${fixture.matchId ? 'cursor-pointer' : ''}`}
 >
 <div className="bg-tourney-gold px-4 py-1.5 flex items-center gap-2">
 <Trophy className="w-3.5 h-3.5 text-tourney-navy" />
 <span className="text-sm font-extrabold uppercase tracking-wider text-tourney-navy">
 {t('schedule_final', 'Final')}
 </span>
 </div>
 <div className="p-4 space-y-1">
 <p className="font-black text-body-small">
 <span className={undecided && isPlaceholderTeam(fixture.homeTeam) ? 'italic text-[var(--muted-foreground)]' : ''}>
 {fixture.homeTeam}
 </span>
 {' vs '}
 <span className={undecided && isPlaceholderTeam(fixture.awayTeam) ? 'italic text-[var(--muted-foreground)]' : ''}>
 {fixture.awayTeam || t('schedule_tbd', 'TBD')}
 </span>
 </p>
 {scoreLine && <p className="text-caption text-[var(--muted-foreground)]">{scoreLine}</p>}
 {fixture.winner && (
 <p className="font-black text-tourney-navy dark:text-white text-caption flex items-center gap-2">
 <Trophy className="w-3.5 h-3.5 text-amber-500" /> {t('tournaments_champion', 'Champion')}: {fixture.winner}
 </p>
 )}
 {fixture.matchId && (
 <Link href={`/matches/center/${fixture.matchId}`} className="font-bold text-tourney-navy dark:text-white hover:underline text-caption">
 {t('schedule_view_match', 'View Match')}
 </Link>
 )}
 </div>
 </div>
 );
 })}
 </div>
 </div>
 </div>
 )}
 </div>
 )}

 {/* Tab 2: Standings / Points Table */}
 {activeTab === 'standings' && (
 <div className="floating-card shadow-elev1 overflow-hidden">
 <div className="grid grid-cols-[24px_1fr_26px_26px_26px_26px_52px_32px] items-center gap-1 px-4 py-2.5 bg-[var(--muted)] border-b border-[var(--border)] text-xs font-extrabold uppercase tracking-wider text-[var(--muted-foreground)]">
 <span className="leading-none">#</span>
 <span className="leading-none">{t('tournaments_id_team', 'Team')}</span>
 <span className="text-center leading-none">P</span>
 <span className="text-center leading-none">W</span>
 <span className="text-center leading-none">T</span>
 <span className="text-center leading-none">L</span>
 <span className="text-right leading-none">NRR</span>
 <span className="text-right leading-none">Pts</span>
 </div>
 <div className="divide-y divide-[var(--border)] num-font">
 {standings.map((s, idx) => (
 <div
 key={s.team}
 className={`grid grid-cols-[24px_1fr_26px_26px_26px_26px_52px_32px] items-center gap-1 px-4 py-3 ${
 tournament && isLeagueTournament(tournament) && standings.length > 4 && idx === 3
 ? 'border-b-2 border-b-emerald-500/60'
 : ''
 }`}
 >
 <span className="font-bold text-[var(--muted-foreground)] leading-none">{idx + 1}</span>
 <span className="font-black truncate text-body-small leading-none">{s.team}</span>
 <span className="font-semibold text-center leading-none">{s.played}</span>
 <span className="font-bold text-center text-emerald-600 leading-none">{s.wins}</span>
 <span className="text-center text-amber-500 leading-none">{s.ties}</span>
 <span className="text-center text-red-500 leading-none">{s.losses}</span>
 <span
 className={`font-semibold text-right text-caption leading-none ${
 s.netRunRate > 0
 ? 'text-emerald-600 dark:text-emerald-400 font-bold'
 : s.netRunRate < 0
 ? 'text-red-500 font-medium'
 : 'text-[var(--muted-foreground)]'
 }`}
 >
 {s.netRunRate > 0 ? `+${s.netRunRate.toFixed(3)}` : s.netRunRate.toFixed(3)}
 </span>
 <span className="font-black text-right text-body leading-none">{s.points}</span>
 </div>
 ))}
 </div>
 </div>
)}

 {/* Tab 3: IPL Playoffs */}
 {activeTab === 'playoffs' && (
 <div className="space-y-4">
 <div className="bg-blue-500/10 border border-blue-500/20 font-semibold dark:text-blue-400 rounded-xl text-caption p-4">
 {t('tournaments_id_playoff_desc', 'IPL-Style Playoff Bracket: Qualifier 1 (Top 2), Eliminator (3rd vs 4th), Qualifier 2, and Final!')}
 </div>

 <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {playoffFixtures.map((fix) => (
 <div
 key={fix.id}
 className="bg-[var(--card)] border border-[var(--border)] shadow-elev1 rounded-2xl p-5 space-y-3"
 >
 <div className="flex items-center justify-between">
 <span className="bg-emerald-500/10 font-extrabold uppercase py-0.5 rounded-full text-caption px-2">
 {fix.stage}
 </span>
 {fix.winner && (
 <span className="font-bold text-caption">
 {t('tournaments_id_winner', 'Winner:')} {fix.winner}
 </span>
)}
 </div>

 <h3 className="font-black text-card-title">
 {fix.homeTeam} {t('analytics_vs', 'vs')} {fix.awayTeam || t('tournaments_id_tbd', 'TBD')}
 </h3>

 {fix.matchId && (fix.winner ? (
 <Link
 href={`/matches/center/${fix.matchId}`}
 className="flex items-center justify-center min-h-[40px] py-2 px-3.5 rounded-xl bg-tourney-navy hover:bg-tourney-navy-deep text-white font-bold text-caption w-full active:scale-[0.98] transition-all"
 >
 {t('schedule_view_match', 'View Match')}
 </Link>
 ) : matchById.get(fix.matchId)?.status !== 'COMPLETED' ? (
 <Link
 href={`/matches/score/${fix.matchId}`}
 className="flex items-center justify-center min-h-[40px] py-2 px-3.5 rounded-xl bg-tourney-navy hover:bg-tourney-navy-deep text-white font-bold text-caption w-full active:scale-[0.98] transition-all"
 >
 {t('panel_resume_scoring', 'Resume Scoring')}
 </Link>
 ) : null)}

 {fix.awayTeam && !fix.winner && (
 <div className="grid border-t border-[var(--border)] grid-cols-2 gap-2 pt-2">
 <button
 onClick={() => handleRecordWinner(fix.id, fix.homeTeam)}
 className="bg-[var(--muted)] hover:bg-emerald-600 hover:text-white font-bold transition-colors truncate px-4 rounded-lg min-h-[40px] w-full py-2 text-caption"
 title={`${fix.homeTeam} ${t('tournaments_id_won', 'Won')}`}
 >
 <span className="truncate block">{fix.homeTeam} {t('tournaments_id_won', 'Won')}</span>
 </button>
 <button
 onClick={() => handleRecordWinner(fix.id, fix.awayTeam!)}
 className="bg-[var(--muted)] hover:bg-emerald-600 hover:text-white font-bold transition-colors truncate px-4 rounded-lg min-h-[40px] w-full py-2 text-caption"
 title={`${fix.awayTeam} ${t('tournaments_id_won', 'Won')}`}
 >
 <span className="truncate block">{fix.awayTeam} {t('tournaments_id_won', 'Won')}</span>
 </button>
 </div>
)}
 </div>
))}
 </div>
 </div>
)}

 {/* Tab 4: Leaderboards (MVP, Orange Cap & Purple Cap) */}
 {activeTab === 'leaders' && (
 <div className="space-y-6">
 {/* MVP — Player of the Tournament (Phase 3.3) */}
 <div className="floating-card shadow-elev1 overflow-hidden">
 <div className="bg-gradient-to-r from-amber-600 to-tourney-gold flex items-center gap-3 px-4 py-3.5">
 <span className="w-8 h-8 rounded-full bg-white/20 flex items-center justify-center shrink-0">
 <Trophy className="w-[18px] h-[18px] text-white" />
 </span>
 <span className="font-black text-white uppercase tracking-wider text-body-small">
 {t('tournaments_id_mvp', 'MVP — Player of the Tournament')}
 </span>
 </div>

 {mvpLeaders.length > 0 && (
 <div className="grid grid-cols-[28px_1fr_54px_54px_54px] items-center gap-2 px-4 py-2 bg-[var(--muted)] border-b border-[var(--border)] text-xs font-extrabold uppercase tracking-wider text-[var(--muted-foreground)]">
 <span />
 <span className="leading-none">{t('tournaments_id_col_player', 'Player')}</span>
 <span className="text-right leading-none">{t('tournaments_id_col_mom', 'MoM')}</span>
 <span className="text-right leading-none">{t('tournaments_id_col_runs', 'Runs')}</span>
 <span className="text-right leading-none">{t('tournaments_id_col_wkts', 'Wkts')}</span>
 </div>
 )}

 <div className="divide-y divide-[var(--border)] text-caption">
 {mvpLeaders.length === 0 ? (
 <div className="p-4">
 <p className="border border-dashed border-[var(--border)] rounded-xl text-center py-6 px-4 italic text-[var(--muted-foreground)]">
 {t('tournaments_id_no_mvp_data', 'No Man of the Match awards yet — complete a match in this tournament to start the MVP race.')}
 </p>
 </div>
 ) : (
 mvpLeaders.slice(0, 10).map((entry, i) => (
 <Link key={entry.playerId ?? `name:${entry.name.toLowerCase()}`} href={playerProfileHref(entry.playerId ?? resolvePlayerKey(matches, entry.name))} className={`grid grid-cols-[28px_1fr_54px_54px_54px] items-center gap-2 px-4 py-3 hover:bg-muted/30 ${i === 0 ? 'bg-amber-500/[0.07] dark:bg-amber-500/10' : ''}`}>
 <span className={`w-6 h-6 rounded-full flex items-center justify-center text-sm font-extrabold shrink-0 ${
 i === 0
 ? 'bg-tourney-gold text-tourney-navy'
 : i < 3
 ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
 : 'text-[var(--muted-foreground)]'
 }`}>
 {i + 1}
 </span>
 <div className="flex-1 min-w-0">
 <span className="font-bold text-body-small inline-flex items-center gap-2">
 {entry.name}
 {i === 0 && <Trophy className="w-4 h-4 text-amber-500 shrink-0" />}
 </span>
 <p className="text-[var(--muted-foreground)] truncate">{entry.team}</p>
 </div>
 <span className={`num-font text-right font-black text-body leading-none ${i === 0 ? 'text-amber-600 dark:text-amber-400' : ''}`}>{entry.awards}</span>
 <span className="num-font text-right font-semibold text-body-small leading-none">{entry.totalRuns}</span>
 <span className="num-font text-right font-semibold text-body-small leading-none">{entry.totalWickets}</span>
 </Link>
 ))
 )}
 </div>
 </div>

 <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
 {/* Orange Cap (Batting) */}
 <div className="floating-card shadow-elev1 overflow-hidden">
 <div className="bg-gradient-to-r from-orange-600 to-amber-500 flex items-center gap-3 px-4 py-3.5">
 <span className="w-8 h-8 rounded-full bg-white/20 flex items-center justify-center shrink-0">
 <Crown className="w-[18px] h-[18px] text-white" />
 </span>
 <span className="font-black text-white uppercase tracking-wider text-body-small">
 {t('tournaments_id_orange_cap', 'Orange Cap — Most Runs')}
 </span>
 </div>

 {battingLeaders.length > 0 && (
 <div className="grid grid-cols-[28px_1fr_46px_54px_54px] items-center gap-2 px-4 py-2 bg-[var(--muted)] border-b border-[var(--border)] text-xs font-extrabold uppercase tracking-wider text-[var(--muted-foreground)]">
 <span />
 <span className="leading-none">{t('tournaments_id_col_batsman', 'Batsman')}</span>
 <span className="text-right leading-none">{t('tournaments_id_col_runs', 'Runs')}</span>
 <span className="text-right leading-none">{t('tournaments_id_col_sr', 'SR')}</span>
 <span className="text-right leading-none">{t('tournaments_id_col_avg', 'Avg')}</span>
 </div>
 )}

 <div className="divide-y divide-[var(--border)] text-caption">
 {battingLeaders.length === 0 ? (
 <p className="italic text-[var(--muted-foreground)] p-6">
 {t('tournaments_id_no_batting_data', 'No match data recorded for this tournament yet.')}
 </p>
) : (
 battingLeaders.slice(0, 10).map((b, i) => (
 <Link key={`${b.name}|${b.team}`} href={playerProfileHref(b.playerId ?? resolvePlayerKey(matches, b.name))} className={`grid grid-cols-[28px_1fr_46px_54px_54px] items-center gap-2 px-4 py-3 hover:bg-muted/30 ${i === 0 ? 'bg-orange-500/[0.07] dark:bg-orange-500/10' : ''}`}>
 <span className={`w-6 h-6 rounded-full flex items-center justify-center text-sm font-extrabold shrink-0 ${
 i === 0
 ? 'bg-orange-600 text-white'
 : i < 3
 ? 'bg-orange-500/15 text-orange-700 dark:text-orange-300'
 : 'text-[var(--muted-foreground)]'
 }`}>
 {i + 1}
 </span>
 <div className="flex-1 min-w-0">
 <span className="font-bold text-body-small inline-flex items-center gap-2">
 {b.name}
 {i === 0 && <Crown className="w-4 h-4 text-orange-500 shrink-0" />}
 </span>
 <p className="text-[var(--muted-foreground)] truncate">{b.team} • {b.innings} {t('tournaments_id_innings', 'innings')}</p>
 </div>
 <span className={`num-font text-right font-black text-body leading-none ${i === 0 ? 'text-orange-600 dark:text-orange-400' : ''}`}>{b.runs}</span>
 <span className="num-font text-right font-semibold text-body-small leading-none">{b.strikeRate.toFixed(1)}</span>
 <span className="num-font text-right font-semibold text-body-small leading-none">{b.average.toFixed(1)}</span>
 </Link>
))
)}
 </div>
 </div>

 {/* Purple Cap (Bowling) */}
 <div className="floating-card shadow-elev1 overflow-hidden">
 <div className="bg-gradient-to-r from-purple-700 to-violet-500 flex items-center gap-3 px-4 py-3.5">
 <span className="w-8 h-8 rounded-full bg-white/20 flex items-center justify-center shrink-0">
 <Crown className="w-[18px] h-[18px] text-white" />
 </span>
 <span className="font-black text-white uppercase tracking-wider text-body-small">
 {t('tournaments_id_purple_cap', 'Purple Cap — Most Wickets')}
 </span>
 </div>

 {bowlingLeaders.length > 0 && (
 <div className="grid grid-cols-[28px_1fr_54px_54px_46px] items-center gap-2 px-4 py-2 bg-[var(--muted)] border-b border-[var(--border)] text-xs font-extrabold uppercase tracking-wider text-[var(--muted-foreground)]">
 <span />
 <span className="leading-none">{t('tournaments_id_col_bowler', 'Bowler')}</span>
 <span className="text-right leading-none">{t('tournaments_id_col_wkts', 'Wkts')}</span>
 <span className="text-right leading-none">{t('tournaments_id_col_econ', 'Econ')}</span>
 <span className="text-right leading-none">{t('tournaments_id_col_best', 'Best')}</span>
 </div>
 )}

 <div className="divide-y divide-[var(--border)] text-caption">
 {bowlingLeaders.length === 0 ? (
 <p className="italic text-[var(--muted-foreground)] p-6">
 {t('tournaments_id_no_bowling_data', 'No bowling data recorded for this tournament yet.')}
 </p>
) : (
 bowlingLeaders.slice(0, 10).map((b, i) => (
 <Link key={`${b.name}|${b.team}`} href={playerProfileHref(b.playerId ?? resolvePlayerKey(matches, b.name))} className={`grid grid-cols-[28px_1fr_54px_54px_46px] items-center gap-2 px-4 py-3 hover:bg-muted/30 ${i === 0 ? 'bg-purple-500/[0.07] dark:bg-purple-500/10' : ''}`}>
 <span className={`w-6 h-6 rounded-full flex items-center justify-center text-sm font-extrabold shrink-0 ${
 i === 0
 ? 'bg-purple-600 text-white'
 : i < 3
 ? 'bg-purple-500/15 text-purple-700 dark:text-purple-300'
 : 'text-[var(--muted-foreground)]'
 }`}>
 {i + 1}
 </span>
 <div className="flex-1 min-w-0">
 <span className="font-bold text-body-small inline-flex items-center gap-2">
 {b.name}
 {i === 0 && <Crown className="w-4 h-4 text-purple-500 shrink-0" />}
 </span>
 <p className="text-[var(--muted-foreground)] truncate">{b.team} • {b.innings} {t('tournaments_id_innings', 'innings')}</p>
 </div>
 <span className={`num-font text-right font-black text-body leading-none ${i === 0 ? 'text-purple-600 dark:text-purple-400' : ''}`}>{b.wickets}</span>
 <span className="num-font text-right font-semibold text-body-small leading-none">{b.economy.toFixed(2)}</span>
 <span className="num-font text-right font-semibold text-body-small leading-none">{b.bestFigures}</span>
 </Link>
))
)}
 </div>
 </div>
 </div>
 </div>
)}
 </RevealGroup>
 <ConfirmationDialog
 open={confirmAction !== null}
 title={confirmAction === 'league' ? t('schedule_regen_rr_title', 'Regenerate round-robin fixtures?') : t('schedule_regen_ko_title', 'Regenerate knockout bracket?')}
 description={
 confirmAction === 'league'
 ? t('schedule_regen_rr_desc', 'This replaces the current league schedule. Linked results on replaced fixtures will be re-matched at next load, but manual changes to the schedule are lost.')
 : t('schedule_regen_ko_desc', 'This replaces the current semi-final and final fixtures with a fresh bracket from the current standings.')
 }
 confirmLabel={t('schedule_regenerate', 'Regenerate')}
 destructive
 onConfirm={() => {
 const action = confirmAction;
 setConfirmAction(null);
 if (action === 'league') void buildLeagueSchedule();
 else if (action === 'knockout') void buildKnockoutSchedule();
 }}
 onCancel={() => setConfirmAction(null)}
 />

 <UnifiedModal
 open={tossFixture !== null}
 onClose={() => setTossFixture(null)}
 ariaLabel={t('newm_toss_results', 'Toss Results')}
 >
 {tossFixture && (
 <div className="p-5 space-y-4" data-testid="tournament-toss-step">
 <div>
 <h2 className="text-lg font-black">{t('newm_toss_results', 'Toss Results')}</h2>
 <p className="text-caption text-[var(--muted-foreground)] font-semibold mt-0.5">
 {tossFixture.homeTeam} {t('analytics_vs', 'vs')} {tossFixture.awayTeam}
 </p>
 </div>
 <div>
 <p className="font-semibold text-caption mb-2 text-[var(--muted-foreground)]">{t('newm_who_won_toss', 'Who won the toss?')}</p>
 <div className="grid grid-cols-2 gap-2">
 {(['home', 'away'] as const).map((side) => (
 <button
 key={side}
 type="button"
 aria-pressed={tossWinnerSide === side}
 onClick={() => setTossWinnerSide(side)}
 className={`p-3 min-h-[44px] rounded-xl border text-left font-bold text-caption transition-all flex items-center gap-2 ${
 tossWinnerSide === side
 ? 'border-emerald-500 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 shadow-elev2'
 : 'border-[var(--border)] bg-[var(--muted)] text-[var(--muted-foreground)] shadow-elev1'
 }`}
 >
 <TeamBadgeIcon type={side} size="xs" />
 <span className="block truncate font-extrabold text-body-small min-w-0">
 {side === 'home' ? tossFixture.homeTeam : tossFixture.awayTeam}
 </span>
 </button>
 ))}
 </div>
 </div>
 <div>
 <p className="font-semibold text-caption mb-2 text-[var(--muted-foreground)]">{t('newm_toss_decision', 'Toss decision')}</p>
 <div className="grid grid-cols-2 gap-2">
 {(['Batting', 'Bowling'] as const).map((decision) => (
 <button
 key={decision}
 type="button"
 aria-pressed={tossDecision === decision}
 onClick={() => setTossDecision(decision)}
 className={`p-3 min-h-[44px] rounded-xl border text-center font-bold text-caption transition-all flex items-center justify-center gap-2 ${
 tossDecision === decision
 ? 'border-emerald-500 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 shadow-elev2'
 : 'border-[var(--border)] bg-[var(--muted)] text-[var(--muted-foreground)] shadow-elev1'
 }`}
 >
 <img
 src={decision === 'Batting' ? '/assets/illustrations/st_bat.png' : '/assets/illustrations/opening_bowler.png'}
 alt=""
 aria-hidden="true"
 className="object-contain shrink-0 w-4 h-4"
 />
 <span className="truncate">
 {decision === 'Batting'
 ? t('newm_elected_bat', 'Elected to Bat')
 : t('newm_elected_bowl', 'Elected to Bowl')}
 </span>
 </button>
 ))}
 </div>
 </div>
 <p className="text-caption font-bold text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 rounded-xl px-3 py-2.5 text-center">
 {t('tourney_toss_bats_first', '{team} will bat first').replace(
 '{team}',
 (tossWinnerSide === 'home') === (tossDecision === 'Batting')
 ? tossFixture.homeTeam
 : tossFixture.awayTeam || ''
 )}
 </p>
 <div className="flex gap-3">
 <button
 type="button"
 onClick={() => setTossFixture(null)}
 className="min-h-[44px] flex-1 rounded-xl border border-[var(--border)] px-4 font-medium"
 >
 {t('cancel', 'Cancel')}
 </button>
 <button
 type="button"
 onClick={() => {
 const fixture = tossFixture;
 setTossFixture(null);
 handleLaunchMatch(fixture, tossWinnerSide, tossDecision);
 }}
 className="min-h-[44px] flex-[2] rounded-xl px-4 font-bold bg-tourney-navy hover:bg-tourney-navy-deep text-white flex items-center justify-center gap-2"
 >
 <Play className="fill-current shrink-0 w-3.5 h-3.5" />
 {t('tournaments_id_score_match', 'Score Match')}
 </button>
 </div>
 </div>
 )}
 </UnifiedModal>

 </div>
);
}
