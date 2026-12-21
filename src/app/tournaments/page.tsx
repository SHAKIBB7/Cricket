'use client';

import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
 Trophy,
 PlusCircle,
 Users,
 Calendar,
 ArrowRight,
 Trash2,
 Award,
 Layers,
 X,
 Loader2,
 AlertCircle,
 CheckCircle2,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
/**
 * Performance fix programme 2026-11-15 (Fix 5): FeatureHubRepository
 * is loaded dynamically. Its static chain (repository -> SyncEngine
 * -> Firebase + Supabase SDKs) previously sat in this route's
 * initial bundle and parsed during the page-transition slide
 * (Home->Teams transition measured a 107ms long task). Every call
 * site is inside an async handler/effect, so the repository chunk
 * now loads after mount, in parallel with the loading skeleton.
 * Behaviour and results are unchanged.
 */
async function loadFeatureHubRepository() {
  return (await import('@/infrastructure/storage/FeatureHubRepository')).FeatureHubRepository;
}
import { Tournament, TournamentFormat } from '@/domain/tournament/types';
import { TournamentEngine } from '@/domain/tournament/TournamentEngine';
import { SavedTeam } from '@/infrastructure/database/dexie-db';
import { ConfirmationDialog } from '@/components/overlay/ConfirmationDialog';
import { showAppToast } from '@/components/common/AppToast';
import { useDismissGuard } from '@/hooks/useUnsavedChanges';
import { NumericInput } from '@/components/common/NumericInput';
import { OversSelector } from '@/components/common/OversSelector';
import { TournamentCardSkeleton } from '@/components/common/Skeleton';
import { CompactDropdown } from '@/components/common/CompactDropdown';
import { useLanguage } from '@/context/LanguageContext';
import { useLoadReveal } from '@/hooks/useLoadReveal';
import { withLoadTimeout } from '@/lib/loadTimeout';
import { attemptChunkRecovery } from '@/lib/chunk-recovery';
import { RevealGroup, RevealItem } from '@/components/motion/Reveal';
import { Entrance } from '@/components/motion/Entrance';
import dynamic from 'next/dynamic';
/**
 * Public tournaments tab (TAIMUR, 2026-12-14): discovery list
 * lives inside Tournaments & Leagues, not a separate Home box.
 * Dynamically imported so its Firestore subscription chunk
 * loads only when the Public tab is first opened — this
 * route's initial bundle stays as light as before.
 */
const PublicTournamentsList = dynamic(
  () =>
    import('@/components/live/PublicTournamentsList').then(
      (mod) => mod.PublicTournamentsList
    ),
  { ssr: false }
);

export default function TournamentsPage() {
 const { t: tr } = useLanguage();
 const router = useRouter();
 const { user } = useAuth();

 const [mounted, setMounted] = useState(false);
 const [tournaments, setTournaments] = useState<Tournament[]>([]);
 const [savedTeams, setSavedTeams] = useState<SavedTeam[]>([]);
 const [showCreateModal, setShowCreateModal] = useState(false);
 const [tournamentToDelete, setTournamentToDelete] = useState<string | null>(null);
 const [loading, setLoading] = useState(true);
 const [tab, setTab] = useState<'my' | 'public'>('my');
 // Motion system (TAIMUR, 2026-11-11): the skeleton shows only
 // past the 150ms gate, and `reveal` arms the one-shot staggered
 // scale-in for the tournament cards when data lands after it.
 const { showSkeleton, reveal, timedOut } = useLoadReveal(loading);
 const [loadError, setLoadError] = useState(false);
 const [isSaving, setIsSaving] = useState(false);
 const savingRef = useRef(false);
 const [formError, setFormError] = useState<string | null>(null);
 const [successToast, setSuccessToast] = useState<string | null>(null);

 // Form State
 const [name, setName] = useState('');
 const [format, setFormat] = useState<TournamentFormat>('league');
 const [matchOvers, setMatchOvers] = useState<number | string>(16);
 const [leagueMeetings, setLeagueMeetings] = useState<number | string>(1);
 const [selectedTeamNames, setSelectedTeamNames] = useState<string[]>([]);
 const [customTeamInput, setCustomTeamInput] = useState('');

 // F4-06: unsaved-changes protection for the create dialog. The
 // create form's pristine state is its initial values (it resets
 // after a successful save), so "dirty" = any field moved off them.
 const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
 const isCreateDirty =
   name.trim() !== '' ||
   format !== 'league' ||
   String(matchOvers) !== '16' ||
   String(leagueMeetings) !== '1' ||
   selectedTeamNames.length > 0 ||
   customTeamInput.trim() !== '';
 const closeCreateModal = () => {
   setShowCreateModal(false);
   setFormError(null);
 };
 const requestCreateDismiss = useDismissGuard(isCreateDirty && !isSaving, () =>
   setShowDiscardConfirm(true)
 );

 // F4-08: Escape closes the dialog (through the dismiss guard when
 // dirty). While the discard confirmation is up, Escape belongs to
 // that dialog (it cancels back to the form).
 useEffect(() => {
   if (!showCreateModal || showDiscardConfirm) return;
   const handler = (e: KeyboardEvent) => {
     if (e.key === 'Escape' && !isSaving) requestCreateDismiss(closeCreateModal);
   };
   window.addEventListener('keydown', handler);
   return () => window.removeEventListener('keydown', handler);
 }, [showCreateModal, showDiscardConfirm, isSaving, requestCreateDismiss]);

 useEffect(() => {
   setMounted(true);
   loadData();
 }, []);

 useEffect(() => {
   if (showCreateModal) {
     const originalOverflow = document.body.style.overflow;
     document.body.style.overflow = 'hidden';
     return () => {
       document.body.style.overflow = originalOverflow;
     };
   }
 }, [showCreateModal]);

 useEffect(() => {
   if (successToast) {
     const timer = setTimeout(() => {
       setSuccessToast(null);
     }, 4000);
     return () => clearTimeout(timer);
   }
 }, [successToast]);

 // C2: try/catch/finally (mirroring the Teams page loadTeams
 // pattern) plus an error state — a rejected Dexie read used to
 // leave `loading` true forever with the skeleton on screen.
 async function loadData() {
 setLoadError(false);
 try {
 // 2026-12-21: race the whole load against a timeout — a
 // hanging dynamic-import chunk (stale SW after a deploy) or a
 // blocked Dexie open never settles, and try/catch/finally
 // alone left the skeleton up forever on TAIMUR's phone.
 const [tourneys, teams] = await withLoadTimeout(
 (async () => {
 const FeatureHubRepository = await loadFeatureHubRepository();
 return Promise.all([
 FeatureHubRepository.loadTournaments(),
 FeatureHubRepository.loadTeams(),
 ]);
 })(),
 'Tournaments load',
 );
 setTournaments(tourneys);
 setSavedTeams(teams);
 } catch (err) {
 console.error('[TournamentsPage] Failed to load tournaments:', err);
 // A chunk-skew failure means this runtime is a stale build:
 // reload once into the fresh shell instead of only showing
 // the error card (the global guard never sees errors this
 // catch swallows).
 if (attemptChunkRecovery(err)) return;
 setLoadError(true);
 } finally {
 setLoading(false);
 }
 }

 const handleAddCustomTeam = () => {
 if (!customTeamInput.trim()) return;
 if (!selectedTeamNames.includes(customTeamInput.trim())) {
 setSelectedTeamNames([...selectedTeamNames, customTeamInput.trim()]);
 }
 setCustomTeamInput('');
 };

 const toggleSavedTeam = (teamName: string) => {
 if (selectedTeamNames.includes(teamName)) {
 setSelectedTeamNames(selectedTeamNames.filter((t) => t !== teamName));
 } else {
 setSelectedTeamNames([...selectedTeamNames, teamName]);
 }
 };

 const handleCreateTournament = async (e: React.FormEvent) => {
 e.preventDefault();
 if (isSaving) return;
 if (savingRef.current) return;
 savingRef.current = true;
 setFormError(null);

 const trimmedName = name.trim();
 if (!trimmedName) {
   setFormError(tr('tournaments_err_name_required', 'Please enter a tournament name.'));
   savingRef.current = false;
   return;
 }
 if (trimmedName.length < 2) {
   setFormError(tr('tournaments_err_name_short', 'Tournament name must be at least 2 characters.'));
   savingRef.current = false;
   return;
 }
 if (trimmedName.length > 100) {
   setFormError(tr('tournaments_err_name_long', 'Tournament name cannot exceed 100 characters.'));
   savingRef.current = false;
   return;
 }

 const isDuplicate = tournaments.some(
   (t) => t.name.trim().toLowerCase() === trimmedName.toLowerCase()
 );
 if (isDuplicate) {
   setFormError(`${tr('tournaments_err_duplicate_prefix', 'A tournament with the name')} "${trimmedName}" ${tr('tournaments_err_duplicate_suffix', 'already exists. Please choose a distinct name.')}`);
   savingRef.current = false;
   return;
 }

 if (selectedTeamNames.length < 2) {
   setFormError(tr('tournaments_err_min_teams', 'Please add at least 2 teams to create a tournament.'));
   savingRef.current = false;
   return;
 }
 if (selectedTeamNames.length > 64) {
   setFormError(tr('tournaments_err_max_teams', 'A tournament cannot exceed 64 participating teams.'));
   savingRef.current = false;
   return;
 }

 const cleanTeams = selectedTeamNames.map((t) => t.trim()).filter(Boolean);
 const uniqueTeams = Array.from(new Set(cleanTeams));
 if (uniqueTeams.length < 2) {
   setFormError(tr('tournaments_err_unique_teams', 'Please ensure at least 2 unique teams are selected.'));
   savingRef.current = false;
   return;
 }

 const parsedOvers = Number(matchOvers);
 if (isNaN(parsedOvers) || parsedOvers < 1 || parsedOvers > 90) {
   setFormError(tr('tournaments_err_overs_range', 'Match overs must be between 1 and 90.'));
   savingRef.current = false;
   return;
 }

 const parsedMeetings = Number(leagueMeetings);
 if (format === 'league' && (isNaN(parsedMeetings) || parsedMeetings < 1 || parsedMeetings > 5)) {
   setFormError(tr('tournaments_err_meetings_range', 'Meetings per pair must be between 1 and 5.'));
   savingRef.current = false;
   return;
 }

 setIsSaving(true);
 try {
   const tourney = TournamentEngine.createTournament({
     name: trimmedName,
     format,
     teams: uniqueTeams,
     matchOvers: parsedOvers,
     leagueMeetings: parsedMeetings,
   });

   if (user?.uid) {
     tourney.userId = user.uid;
   }
   tourney.updatedAt = new Date().toISOString();

   const FeatureHubRepository = await loadFeatureHubRepository();
   await FeatureHubRepository.saveTournament(tourney);

   const verified = await FeatureHubRepository.getTournament(tourney.id);
   if (!verified) {
     throw new Error('Verification failed: Tournament was not saved to storage.');
   }

   setSuccessToast(`${tr('tournaments_toast_created_prefix', 'Tournament')} "${tourney.name}" ${tr('tournaments_toast_created_suffix', 'created and synced successfully!')}`);
   setShowCreateModal(false);
   setName('');
   setSelectedTeamNames([]);
   setFormError(null);
   await loadData();
   router.push(`/tournaments/${tourney.id}`);
 } catch (err: any) {
   setFormError(err.message || tr('tournaments_err_create_failed', 'Error creating tournament. Please try again.'));
 } finally {
   setIsSaving(false);
   savingRef.current = false;
 }
 };

 const handleDelete = (id: string, e: React.MouseEvent) => {
 e.stopPropagation();
 setTournamentToDelete(id);
 };

 const executeDelete = async () => {
 if (!tournamentToDelete) return;
 // C-4 (bug hunt 2026-11-12): this await was unguarded — a storage
 // failure left the confirm dialog hanging with no error and an
 // unhandled rejection. Mirror the teams-page delete pattern:
 // state changes only on success; failures surface via AppToast.
 try {
 const FeatureHubRepository = await loadFeatureHubRepository();
 await FeatureHubRepository.deleteTournament(tournamentToDelete);
 // Tournament Centre (2026-12-14 audit): deleting a public
 // tournament must also remove its public snapshot, or it
 // stays listed in Discovery forever. Best-effort: local
 // delete already succeeded; failure surfaces as a toast.
 try {
 const { unpublishTournament } = await import(
 '@/infrastructure/live/TournamentPublishService'
 );
 await unpublishTournament(tournamentToDelete);
 } catch {
 showAppToast(
 tr(
 'tc_unpublish_failed',
 'Public page could not be removed — check your connection and sign-in, then try again.'
 ),
 { variant: 'error' }
 );
 }
 loadData();
 } catch (err: any) {
 console.error('[TournamentsPage] Failed to delete tournament:', err);
 showAppToast(err?.message || tr('tournaments_err_delete_failed', 'Failed to delete tournament.'), { variant: 'error' });
 } finally {
 setTournamentToDelete(null);
 }
 };

 return (
 <div className="max-w-5xl xl:max-w-6xl mx-auto space-y-4 sm:space-y-5 w-full pb-safe pb-8">
 <ConfirmationDialog
 open={!!tournamentToDelete}
 destructive
 title={tr('tournaments_delete_title', 'Delete this tournament?')}
 description={tr('history_delete_desc', 'This cannot be undone.')}
 confirmLabel={tr('history_delete', 'Delete')}
 onConfirm={executeDelete}
 onCancel={() => setTournamentToDelete(null)}
 />
 {/* F4-06: discard confirmation for the create dialog's dismiss guard */}
 <ConfirmationDialog
 open={showDiscardConfirm}
 destructive
 title={tr('teams_discard_title', 'Discard changes?')}
 description={tr('tournaments_discard_desc', 'You have unsaved changes in this tournament. Discard them?')}
 confirmLabel={tr('teams_discard', 'Discard')}
 cancelLabel={tr('teams_keep_editing', 'Keep editing')}
 onConfirm={() => {
   setShowDiscardConfirm(false);
   closeCreateModal();
 }}
 onCancel={() => setShowDiscardConfirm(false)}
 />
 {/* Header — Light Refined (TAIMUR pick, 2026-11-11): the page
     icon sits in a navy medallion, the title takes the card
     bands' navy, and a gold rule ties the header to the cards. */}
 <div className="pt-3 sm:pt-4">
 <div className="flex items-center gap-3">
 <span className="flex items-center justify-center w-11 h-11 rounded-full bg-tourney-navy shrink-0">
 <Trophy className="text-tourney-gold w-5 h-5" />
 </span>
 <div className="min-w-0">
 <h1 className="font-black tracking-tight text-h2 text-tourney-navy dark:text-white">
 <span>{tr('home_tournaments_leagues', 'Tournaments & Leagues')}</span>
 </h1>
 <p className="text-caption">
 {tr('tournaments_subtitle', 'Manage Knockout brackets, Round-Robin leagues, IPL playoffs & standings')}
 </p>
 </div>
 </div>
 <div className="h-[3px] rounded-full bg-tourney-gold mt-3" />
 </div>

 {/* My | Public segmented control (TAIMUR, 2026-12-14):
     public-tournament browsing attaches to this existing
     Tournaments option instead of a separate Home box. */}
 <div
 role="tablist"
 aria-label={tr('home_tournaments_leagues', 'Tournaments & Leagues')}
 className="flex rounded-full border border-[var(--border)] bg-[var(--card)] p-1 shadow-elev1"
 >
 {(
 [
 { key: 'my', label: tr('tc_my_tournaments', 'My Tournaments') },
 { key: 'public', label: tr('tc_discovery_title', 'Public Tournaments') },
 ] as const
 ).map((item) => (
 <button
 key={item.key}
 type="button"
 role="tab"
 aria-selected={tab === item.key}
 onClick={() => setTab(item.key)}
 className={`flex-1 rounded-full px-3 py-2 text-md font-bold transition-all active:scale-[0.98] ${
 tab === item.key
 ? 'bg-emerald-700 text-white dark:bg-emerald-600'
 : 'text-[var(--muted-foreground)]'
 }`}
 >
 {item.label}
 </button>
 ))}
 </div>

 {/* Tournaments Grid / Public discovery list */}
 {tab === 'public' ? (
 <PublicTournamentsList />
 ) : (loadError && !loading) || (timedOut && loading) ? (
 <div className="bg-[var(--card)] border border-red-300 dark:border-red-500/40 text-center rounded-2xl p-10 space-y-3 shadow-elev1" data-testid="tournaments-load-error">
 <h2 className="font-bold text-body">{tr('tournaments_load_error', "Couldn't load your tournaments")}</h2>
 <p className="text-caption max-w-sm mx-auto">
 {tr('tournaments_load_error_desc', 'Something went wrong reading your saved tournaments. Your data is still on this device — please try again.')}
 </p>
 <button
 type="button"
 onClick={() => {
 setLoading(true);
 loadData();
 }}
 className="bg-emerald-600 font-bold rounded-xl text-caption min-h-[38px] px-4 py-2 shadow-elev2 text-white transition-all active:scale-[0.98]"
 >
 {tr('retry', 'Retry')}
 </button>
 </div>
 ) : showSkeleton ? (
 <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-4" data-testid="tournaments-skeleton-grid">
 <TournamentCardSkeleton />
 <TournamentCardSkeleton />
 <TournamentCardSkeleton />
 </div>
 ) : loading ? (
 // Motion system gate: data arriving within 150ms renders
 // plainly — before the gate trips, the grid area stays empty
 // under the page chrome (no skeleton flash). showSkeleton is
 // checked BEFORE `loading` because useLoadReveal holds the
 // skeleton up after `loading` flips false (data in before the
 // 290ms reveal floor) so the swap is skeleton -> reveal.
 <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-4" aria-hidden="true" />
 ) : tournaments.length === 0 ? (
<Entrance fadeOnly>
<div className="bg-[var(--card)] border border-[var(--border)] border-dashed text-center rounded-2xl p-10 space-y-3 shadow-elev1">
 <div className="bg-amber-500/10 flex items-center justify-center rounded-full text-amber-500 mx-auto w-12 h-12">
 <Trophy className="w-6 h-6" />
 </div>
 <h2 className="font-bold text-body">{tr('tournaments_empty_title', 'No Tournaments Yet')}</h2>
 <p className="text-caption max-w-sm mx-auto">
 {tr('tournaments_empty_desc', 'Create an IPL-style league tournament or a knockout cup with automatic fixtures and standings.')}
 </p>
 <button
 type="button"
 onClick={() => setShowCreateModal(true)}
 className="bg-emerald-600 font-bold rounded-xl text-caption min-h-[38px] px-4 py-2 shadow-elev2 transition-all active:scale-[0.98]"
 >
 {tr('tournaments_create', 'Create Tournament')}
 </button>
</div>
</Entrance>
) : (
<div className="space-y-4">
<RevealGroup active={reveal}>
 <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-4">
 {tournaments.map((t, tIndex) => {
 const completedFixtures = t.fixtures.filter((f) => f.winner || f.isTie).length;

 return (
 // F3/H-4: no per-card FadeInUp — the cards mount mid-slide when
 // the Dexie load resolves, and a nested 250ms transform+opacity
 // animation inside the sliding page reads as a second settle.
 // Motion system (TAIMUR, 2026-11-11): the RevealItem wrapper is
 // the sanctioned exception — useLoadReveal arms it only when
 // data arrives AFTER a shown skeleton (never mid-slide, never
 // for fast loads), transform+opacity only. h-full on both the
 // item and the card keeps the card filling its grid cell
 // exactly as the bare card did (champion band mt-auto intact).
 <RevealItem key={t.id} index={tIndex} className="h-full">
 <div
 onClick={() => router.push(`/tournaments/${t.id}`)}
 tabIndex={0}
 onKeyDown={(e) => {
 if (e.currentTarget !== e.target) return;
 if (e.key === 'Enter' || e.key === ' ') {
 e.preventDefault();
 router.push(`/tournaments/${t.id}`);
 }
 }}
 className="floating-card shadow-elev1 overflow-hidden transition-all active:scale-[0.99] cursor-pointer flex flex-col h-full cv-auto"
 >
 {/* Matchday band (TAIMUR pick, 2026-11-11): the same navy band
     as the Teams page — a gold trophy medallion, the name in
     white, the format pill ON the name row (TAIMUR's reference
     image, 2026-11-11), and delete as a white circular button.
     The name is 20px and the medallion/pill compact so the
     longest real name (NARSINGDI TOPY) fits the row at 393px
     without truncation — verified by on-screen measurement. */}
 <div className="bg-tourney-navy flex items-center gap-2 px-3 py-2.5">
 <div className="flex items-center justify-center w-8 h-8 rounded-full border-2 border-amber-400/70 shrink-0">
 <Trophy className="w-4 h-4 text-amber-400" />
 </div>
 <h2 className="font-black tracking-tight truncate text-[20px] leading-tight text-white flex-1 min-w-0">{t.name}</h2>
 <span className="shrink-0 bg-tourney-gold text-tourney-navy font-extrabold uppercase tracking-wider px-2 py-1 rounded-full text-xs">
 {t.format === 'league'
 ? tr('tournaments_format_league_short', 'League')
 : tr('tournaments_format_knockout_short', 'Knockout')}
 </span>
 <button
 onClick={(e) => handleDelete(t.id, e)}
 className="flex items-center justify-center rounded-full bg-white hover:bg-red-100 text-tourney-navy hover:text-red-600 min-h-[36px] min-w-[36px] p-1.5 shrink-0 transition-colors"
 title={tr('tournaments_delete', 'Delete Tournament')}
 aria-label={tr('tournaments_delete', 'Delete Tournament')}
 >
 <Trash2 className="w-4 h-4" />
 </button>
 </div>

 {/* Stat strip: Teams / Overs / Meetings (league) or Matches */}
 <div className="grid grid-cols-3 divide-x divide-[var(--border)]">
 <div className="py-2 px-2 text-center min-w-0">
 <div className="text-sm font-bold uppercase tracking-wider leading-none text-[var(--muted-foreground)]">
 {tr('tournaments_teams_suffix', 'Teams')}
 </div>
 <div className="font-black truncate text-4xl leading-none mt-1 num-font">{t.teams.length}</div>
 </div>
 <div className="py-2 px-2 text-center min-w-0">
 <div className="text-sm font-bold uppercase tracking-wider leading-none text-[var(--muted-foreground)]">
 {tr('tournaments_overs_label', 'Overs')}
 </div>
 <div className="font-black truncate text-4xl leading-none mt-1 num-font">{t.matchOvers}</div>
 </div>
 {t.format === 'league' ? (
 <div className="py-2 px-2 text-center min-w-0">
 <div className="text-sm font-bold uppercase tracking-wider leading-none text-[var(--muted-foreground)]">
 {tr('tournaments_meetings_suffix', 'Meetings')}
 </div>
 <div className="font-black truncate text-4xl leading-none mt-1 num-font">{t.leagueMeetings}x</div>
 </div>
 ) : (
 <div className="py-2 px-2 text-center min-w-0">
 <div className="text-sm font-bold uppercase tracking-wider leading-none text-[var(--muted-foreground)]">
 {tr('tournaments_matches_label', 'Matches')}
 </div>
 <div className="font-black truncate text-4xl leading-none mt-1 num-font">{t.fixtures.length}</div>
 </div>
 )}
 </div>

 {/* Champion band or segmented progress — one segment per
     fixture, emerald as each match completes. */}
 {t.champion ? (
 <div className="bg-tourney-gold flex items-center gap-3 px-4 py-2.5 mt-auto">
 <span className="flex items-center justify-center w-8 h-8 rounded-full border-2 border-tourney-navy/50 shrink-0"><Trophy className="text-tourney-navy w-4 h-4" /></span>
 <span className="uppercase font-bold text-white text-sm">{tr('tournaments_champion', 'Champion')}</span>
 <span className="font-black text-[20px] text-tourney-navy truncate">{t.champion}</span>
 </div>
) : (
 <div className="px-4 py-2.5 space-y-2 mt-auto border-t border-[var(--border)]">
 <div className="flex justify-between font-semibold text-[var(--muted-foreground)] text-xs">
 <span>{tr('tournaments_progress', 'Progress')}</span>
 <span>{completedFixtures} / {t.fixtures.length} {tr('tournaments_matches_suffix', 'matches')}</span>
 </div>
 {t.fixtures.length > 24 ? (
 // F7: cap the rendered segments — a large league card would
 // otherwise carry 100+ segment spans. One proportional bar
 // carries the same information.
 <div className="bg-[var(--muted)] overflow-hidden h-1.5 rounded-full w-full">
 <div
 className="bg-emerald-500 h-full rounded-full"
 style={{ width: `${(completedFixtures / t.fixtures.length) * 100}%` }}
 />
 </div>
) : t.fixtures.length > 0 ? (
 <div className="flex gap-[3px]">
 {t.fixtures.map((f, i) => (
 <span
 key={i}
 className={`h-1.5 flex-1 rounded-full ${f.winner || f.isTie ? 'bg-emerald-500' : 'bg-[var(--muted)]'}`}
 />
 ))}
 </div>
) : (
 <div className="bg-[var(--muted)] overflow-hidden h-1.5 rounded-full w-full" />
 )}
 </div>
)}
 </div>
 </RevealItem>
);
 })}
 </div>
 </RevealGroup>

 <div className="flex justify-center pt-2">
 <button
 type="button"
 onClick={() => setShowCreateModal(true)}
 className="bg-emerald-600 hover:bg-emerald-500 font-bold rounded-xl text-caption min-h-[38px] px-4 py-2 flex items-center gap-2 transition-colors text-white shadow-elev2"
 >
 <PlusCircle className="w-4 h-4" />
 <span>{tr('tournaments_create', 'Create Tournament')}</span>
 </button>
 </div>
 </div>
)}

  {/* Success Toast */}
  {successToast && (
    <Entrance
      role="status"
      aria-live="polite"
      className="fixed top-4 right-4 z-[70] bg-emerald-600 text-white font-bold px-4 py-3 rounded-xl shadow-elev3 flex items-center gap-2 text-caption"
    >
      <CheckCircle2 className="w-4 h-4 shrink-0" />
      <span>{successToast}</span>
      <button
        type="button"
        onClick={() => setSuccessToast(null)}
        className="ml-2 hover:opacity-80 p-0.5"
        aria-label={tr('teams_dismiss_message', 'Dismiss message')}
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </Entrance>
  )}

  {/* ── CREATE TOURNAMENT MODAL (Portalled to document.body to break free from ancestor stacking contexts) ── */}
  {mounted && showCreateModal && createPortal(
    <Entrance fadeOnly
      role="dialog"
      aria-modal="true"
      aria-labelledby="tournament-create-title"
      className="fixed inset-0 !m-0 bg-black/60 backdrop-blur-xs z-[60] overflow-y-auto overscroll-contain flex justify-center items-start sm:items-center p-2.5 sm:p-4 md:p-6 pt-[max(1rem,calc(env(safe-area-inset-top,0px)+0.75rem))] pb-[max(5.5rem,calc(env(safe-area-inset-bottom,0px)+4.5rem))] sm:pb-6 min-h-full"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isSaving) {
          requestCreateDismiss(closeCreateModal);
        }
      }}
    >
      <Entrance
        className="bg-[var(--card)] border border-[var(--border)] shadow-elev3 rounded-2xl flex flex-col max-h-[calc(100dvh-1.5rem)] sm:max-h-[90vh] w-full max-w-lg overflow-hidden my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border)] px-4 sm:px-6 py-4 shrink-0 bg-[var(--card)]">
          <h2 id="tournament-create-title" className="font-black text-card-title">{tr('tournaments_create', 'Create Tournament')}</h2>
          <button
            type="button"
            disabled={isSaving}
            onClick={() => {
              requestCreateDismiss(closeCreateModal);
            }}
            className="hover:bg-[var(--muted)] flex items-center justify-center p-1.5 rounded-lg min-h-[40px] min-w-[40px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors disabled:opacity-40"
            aria-label={tr('teams_close_dialog', 'Close dialog')}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleCreateTournament} className="flex flex-col flex-1 min-h-0 text-body-small">
          <div className="overflow-y-auto overscroll-contain flex-1 min-h-0 p-4 sm:p-6 space-y-4 pb-4">
            {formError && (
              <Entrance
                role="alert"
                id="tournament-form-error"
                className="bg-red-500/10 border border-red-500/30 text-red-500 dark:text-red-400 p-3 rounded-xl flex items-start gap-3 text-xs font-semibold"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="flex-1">{formError}</div>
                <button
                  type="button"
                  onClick={() => setFormError(null)}
                  className="text-red-400 hover:text-red-300 p-0.5"
                  aria-label={tr('tournaments_dismiss_error', 'Dismiss error')}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </Entrance>
            )}

            <div className="space-y-1">
              <label htmlFor="tournament-name" className="font-semibold text-caption">{tr('tournaments_name_label', 'Tournament Name')}</label>
              <input
                id="tournament-name"
                type="text"
                autoComplete="off"
                aria-invalid={formError ? true : undefined}
                aria-describedby={formError ? 'tournament-form-error' : undefined}
                required
                disabled={isSaving}
                placeholder={tr('tournaments_name_placeholder', 'e.g. Bangladesh Premier League')}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (formError) setFormError(null);
                }}
                className="bg-[var(--muted)] border border-[var(--input-border)] font-bold p-card rounded-xl w-full text-body-small disabled:opacity-60 shadow-inset focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              />
            </div>

            <div className="space-y-1">
              <label className="font-semibold text-caption">{tr('tournaments_format', 'Format')}</label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => setFormat('league')}
                  className={`p-3 rounded-xl border text-center font-bold text-caption min-h-btn flex items-center justify-center transition-all ${
                    format === 'league'
                      ? 'border-emerald-500 bg-emerald-500/10 text-emerald-600 shadow-elev2'
                      : 'border-[var(--border)] bg-[var(--muted)] text-[var(--muted-foreground)] shadow-elev1'
                  } disabled:opacity-60`}
                >
                  {tr('tournaments_format_league', 'League (Round Robin + Playoffs)')}
                </button>

                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => setFormat('knockout')}
                  className={`p-3 rounded-xl border text-center font-bold text-caption min-h-btn flex items-center justify-center transition-all ${
                    format === 'knockout'
                      ? 'border-emerald-500 bg-emerald-500/10 text-emerald-600 shadow-elev2'
                      : 'border-[var(--border)] bg-[var(--muted)] text-[var(--muted-foreground)] shadow-elev1'
                  } disabled:opacity-60`}
                >
                  {tr('tournaments_format_knockout', 'Knockout (Bracket Cup)')}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="tournament-match-overs" className="font-semibold text-caption">{tr('tournaments_match_overs', 'Match Overs')}</label>
                <OversSelector
                  id="tournament-match-overs"
                  value={Number(matchOvers) || 16}
                  disabled={isSaving}
                  onChange={(val) => setMatchOvers(val)}
                />
              </div>

              {format === 'league' && (
                <div className="space-y-1">
                  <label htmlFor="tournament-meetings" className="font-semibold text-caption">{tr('tournaments_meetings_per_pair', 'Meetings per Pair')}</label>
                  <NumericInput
                    id="tournament-meetings"
                    min={1}
                    max={5}
                    fallback={1}
                    value={leagueMeetings}
                    disabled={isSaving}
                    onChange={(val) => setLeagueMeetings(val)}
                    className="bg-[var(--muted)] border border-[var(--input-border)] font-bold p-card rounded-xl min-h-[44px] w-full text-body-small text-center shadow-inset focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                  />
                </div>
              )}
            </div>

            {/* Teams Selection */}
            <div className="border-t border-[var(--border)] space-y-2 pt-2">
              <label className="font-semibold flex items-center justify-between text-caption">
                <span>{tr('tournaments_selected_teams', 'Selected Teams')} ({selectedTeamNames.length})</span>
                <span className="text-emerald-600">{tr('tournaments_min_teams', 'Minimum 2 teams')}</span>
              </label>

              {/* Team chips */}
              <div className="flex flex-wrap bg-muted/50 border border-[var(--border)] gap-2 min-h-12 rounded-xl p-2 shadow-inset">
                {selectedTeamNames.length === 0 ? (
                  <span className="italic text-caption p-1">{tr('tournaments_no_teams_selected', 'No teams selected yet')}</span>
                ) : (
                  selectedTeamNames.map((t) => (
                    <span
                      key={t}
                      className="bg-emerald-600 font-bold flex items-center px-4 rounded-lg text-caption gap-2 max-w-full py-1 text-white"
                    >
                      <span className="truncate max-w-[180px]">{t}</span>
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => toggleSavedTeam(t)}
                        className="hover:opacity-80 p-0.5 disabled:opacity-40"
                        aria-label={`${tr('tournaments_remove', 'Remove')} ${t}`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))
                )}
              </div>

              {/* Add Team Dropdown / Input */}
              <div className="flex gap-2 pt-1 items-center">
                <div className="flex-1 min-w-0">
                  <CompactDropdown
                    value={customTeamInput}
                    options={savedTeams
                      .filter((st) => !selectedTeamNames.includes(st.name))
                      .map((st) => ({
                        value: st.name,
                        label: st.name,
                        sublabel: `${st.players.length} ${tr('tournaments_players_squad', 'players squad')}`,
                        badge: tr('tournaments_saved_squad', 'Saved Squad'),
                      }))}
                    onChange={(teamName) => {
                      if (teamName && !selectedTeamNames.includes(String(teamName))) {
                        setSelectedTeamNames([...selectedTeamNames, String(teamName)]);
                        setCustomTeamInput('');
                        if (formError) setFormError(null);
                      }
                    }}
                    onInputChange={(val) => setCustomTeamInput(val)}
                    allowCustomInput
                    disabled={isSaving}
                    placeholder={tr('tournaments_team_picker_placeholder', 'Type or pick team from saved squads...')}
                    inputPlaceholder={tr('tournaments_team_picker_placeholder', 'Type or pick team from saved squads...')}
                    size="sm"
                    emptyMessage={tr('tournaments_team_picker_empty', 'All saved squads selected, or type a custom team name.')}
                    testId="tournament-team-picker"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleAddCustomTeam}
                  disabled={!customTeamInput.trim() || isSaving}
                  className="bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-bold shrink-0 py-2 rounded-xl text-caption min-h-[38px] px-3.5 transition-colors cursor-pointer shadow-elev2"
                >
                  {tr('tournaments_add', 'Add')}
                </button>
              </div>

              {/* Saved Teams Quick Toggles */}
              {savedTeams.length > 0 ? (
                <div className="pt-2">
                  <span className="font-bold text-[var(--muted-foreground)]">{tr('tournaments_saved_teams', 'Saved Teams:')}</span>
                  <div className="flex flex-wrap gap-2 mt-1">
                    {savedTeams.map((st) => {
                      const isSel = selectedTeamNames.includes(st.name);
                      return (
                        <button
                          key={st.id}
                          type="button"
                          disabled={isSaving}
                          onClick={() => {
                            toggleSavedTeam(st.name);
                            if (formError) setFormError(null);
                          }}
                          className={`px-4 py-1 rounded-lg text-caption font-semibold border transition-colors max-w-full truncate disabled:opacity-50 ${
                            isSel
                              ? 'bg-emerald-600 text-white border-emerald-600 shadow-elev2'
                              : 'bg-[var(--muted)] text-[var(--muted-foreground)] border-[var(--border)] shadow-elev1'
                          }`}
                        >
                          {st.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="pt-2 flex items-center justify-between text-caption bg-muted/50 p-2.5 rounded-xl border border-dashed border-[var(--border)]">
                  <span className="text-[var(--muted-foreground)] text-xs">
                    {tr('tournaments_no_saved_teams', 'No saved teams yet. Add custom teams above or create reusable squads.')}
                  </span>
                  <Link
                    href="/teams"
                    className="font-bold text-emerald-600 hover:underline shrink-0 text-xs ml-2"
                  >
                    {tr('tournaments_squad_manager', 'Squad Manager')}
                  </Link>
                </div>
              )}
            </div>
          </div>

          <div className="border-t border-[var(--border)] bg-[var(--card)] px-4 sm:px-6 py-4 shrink-0 pb-safe">
            <button
              type="submit"
              disabled={isSaving}
              className="bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold shadow-elev2 active:scale-[0.99] transition-all py-3 rounded-xl text-body-small min-h-btn w-full flex items-center justify-center gap-2 cursor-pointer"
            >
              {isSaving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span>{tr('tournaments_saving', 'Saving Tournament...')}</span>
                </>
              ) : (
                <>
                  <Trophy className="w-4 h-4 shrink-0" />
                  <span>{tr('tournaments_create_fixtures', 'Create Tournament & Fixtures')}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </Entrance>
    </Entrance>,
    document.body
  )}
</div>
);
}
