'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useShellRouteParam } from '@/lib/useShellRouteParam';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import {
  FileText,
  Lock,
  Share2,
} from 'lucide-react';
import { MatchRepository } from '@/infrastructure/storage/MatchRepository';
import { MatchScorecard, InningsData, Player, Bowler, FallOfWicket, Partnership } from '@/domain/cricket/types';
import {
  cleanPlayerName,
  playerNameKey,
  strikeRate,
  economyRate,
} from '@/domain/cricket/formatters';
import { ManOfTheMatchEngine } from '@/domain/cricket/analytics/ManOfTheMatchEngine';
import { bowlerNamesById } from '@/domain/cricket/analytics/bowlerMatchup';
import { EventSourcedMatchEngine } from '@/domain/cricket/match-engine/EventSourcedMatchEngine';
import { TeamBadgeIcon } from '@/components/common/TeamBadgeIcon';
import { ScoreboardSkeleton } from '@/components/common/Skeleton';
import { Entrance } from '@/components/motion/Entrance';
import { RevealImg } from '@/components/motion/MediaReveal';
import { preloadImages } from '@/lib/preload-images';
import { showAppToast } from '@/components/common/AppToast';
import { shareMatchCenterLink, shareToastMessage, isShareEntrySearch } from '@/features/scoring/share/shareLink';
import { WormChart } from '@/components/scoring/charts/WormChart';
import { ManhattanChart } from '@/components/scoring/charts/ManhattanChart';
import { buildOverSeries } from '@/components/scoring/charts/overSeries';
import { usePdfDownload } from '@/features/scoring/pdf/usePdfDownload';
import { BackButton } from '@/components/navigation';
import { RematchButton } from '@/components/scoring/RematchButton';
import { useLanguage } from '@/context/LanguageContext';

const BatsmanProfileModal = dynamic(
  () => import('@/components/modals/BatsmanProfileModal').then((mod) => mod.BatsmanProfileModal || mod.default),
  { ssr: false }
);
const BowlerProfileModal = dynamic(
  () => import('@/components/modals/BowlerProfileModal').then((mod) => mod.BowlerProfileModal || mod.default),
  { ssr: false }
);

export default function MatchCenterPage() {
  preloadImages('/assets/illustrations/man_of_match.png');
  const router = useRouter();
  const { language, t } = useLanguage();
  // Capacitor shell placeholder-param recovery (no-op on web).
  const matchId = useShellRouteParam('matchId', 2);

  const [match, setMatch] = useState<MatchScorecard | null>(null);
  const [superOverMatch, setSuperOverMatch] = useState<MatchScorecard | null>(null);
  const [activeTab, setActiveTab] = useState<'scorecard' | 'partnerships' | 'info'>('scorecard');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  // Wave U1 (#18): set post-mount when the entry URL carries the
  // shared-link marker (?src=share) — recipients of a PRIVATE
  // match's link get the dedicated private state instead of the
  // bare not-found wall. Read inside the load effect only, so
  // first render stays hydration-safe.
  const [enteredViaShare, setEnteredViaShare] = useState(false);

  // Profile Modals State
  const [selectedBatsman, setSelectedBatsman] = useState<{
    player: Player;
    battingPosition?: number;
    partnerships?: Partnership[];
    fallOfWickets?: FallOfWicket[];
  } | null>(null);

  const [selectedBowler, setSelectedBowler] = useState<{
    bowler: Bowler;
    fallOfWickets?: FallOfWicket[];
  } | null>(null);

  const [isEditingVenue, setIsEditingVenue] = useState(false);
  const [editedVenue, setEditedVenue] = useState('');
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Per-over chart series, rebuilt only when the scorecard changes.
  // Empty arrays for innings whose scorecard carries no recorded
  // over logs (legacy imports) — the Charts section then hides.
  const chartSeries = useMemo(() => {
    if (!match) return { first: [], second: [], hasData: false } as {
      first: ReturnType<typeof buildOverSeries>;
      second: ReturnType<typeof buildOverSeries>;
      hasData: boolean;
    };
    const first = buildOverSeries(match, 1);
    const second = buildOverSeries(match, 2);
    return { first, second, hasData: first.length > 0 || second.length > 0 };
  }, [match]);

  useEffect(() => {
    async function loadMatch() {
      if (!matchId) return;
      if (typeof window !== 'undefined') {
        setEnteredViaShare(isShareEntrySearch(window.location.search));
      }
      // F4-04: the primary local fetch (and the venue resolution below)
      // must not reject unhandled — a storage failure would otherwise
      // strand this page on its skeleton forever.
      let data: MatchScorecard | null = null;
      try {
        data = (await MatchRepository.getMatch(matchId)) ?? null;

      // If not in local IndexedDB (e.g. spectator or new device), fetch from remote
      if (!data) {
        try {
          const { supabase, checkSupabaseConfigured } = await import('@/infrastructure/auth/supabase');
          if (checkSupabaseConfigured()) {
            const { data: remoteData } = await supabase
              .from('matches')
              .select('*')
              .eq('id', matchId)
              .maybeSingle();

            if (remoteData?.scorecard_data) {
              data = remoteData.scorecard_data as MatchScorecard;
            }
          }
        } catch (remoteErr) {
          console.warn('[MatchCenter] Remote Supabase fetch fallback error:', remoteErr);
        }

        // Also check Firebase Firestore (for future Firebase unification)
        if (!data) {
          try {
            const { firestore, checkFirebaseConfigured } = await import('@/infrastructure/auth/firebase');
            if (checkFirebaseConfigured()) {
              const { doc, getDoc } = await import('firebase/firestore');
              const matchDoc = await getDoc(doc(firestore, 'matches', matchId));
              if (matchDoc.exists() && matchDoc.data()?.scorecard_data) {
                data = matchDoc.data().scorecard_data as MatchScorecard;
              }
            }
          } catch (fbErr) {
            console.warn('[MatchCenter] Remote Firestore fetch fallback error:', fbErr);
          }
        }
      }

      if (data) {
        if (!data.venue || data.venue.trim().toLowerCase() === 'unnamed ground') {
          const { ScorecardPdfGenerator } = await import('@/features/scoring/pdf/ScorecardPdfGenerator');
          const resolved = await ScorecardPdfGenerator.resolveGroundName(data);
          if (resolved) {
            data.venue = resolved;
            await MatchRepository.updateMatchVenue(data.id, resolved);
          }
        }
      }
        setMatch(data || null);
        setLoading(false);
      } catch (err) {
        console.error('[MatchCenter] Failed to load match:', err);
        setLoadError(true);
        setLoading(false);
        return;
      }

      // F9-α: load the linked super-over match (local first, then the
      // same Supabase spectator fallback) so MoM can credit super-over
      // performances. Best-effort — MoM falls back to main-match only.
      if (data?.superOverMatchId) {
        try {
          let soData = await MatchRepository.getMatch(data.superOverMatchId);
          if (!soData) {
            const { supabase, checkSupabaseConfigured } = await import('@/infrastructure/auth/supabase');
            if (checkSupabaseConfigured()) {
              const { data: remoteSo } = await supabase
                .from('matches')
                .select('*')
                .eq('id', data.superOverMatchId)
                .maybeSingle();
              if (remoteSo?.scorecard_data) {
                soData = remoteSo.scorecard_data as MatchScorecard;
              }
            }
          }
          if (soData) setSuperOverMatch(soData);
        } catch {
          // Super-over MoM enrichment is best-effort.
        }
      }
    }
    loadMatch();
  }, [matchId]);

  // Real-time Spectator Live Push Synchronization (Firestore & Supabase)
  const isMatchOngoing = match?.status === 'ONGOING';

  useEffect(() => {
    if (!matchId || !isMatchOngoing) return;

    let isSubscribed = true;
    let unsubFirestore: (() => void) | null = null;
    let supaChannel: any = null;

    // 1. Firebase Firestore Real-Time Push Listener
    import('@/infrastructure/auth/firebase').then(async ({ firestore, checkFirebaseConfigured }) => {
      if (!isSubscribed) return;
      if (checkFirebaseConfigured()) {
        try {
          const { doc, onSnapshot } = await import('firebase/firestore');
          unsubFirestore = onSnapshot(
            doc(firestore, 'matches', matchId),
            (snap) => {
              if (!isSubscribed) return;
              if (snap.exists() && snap.data()?.scorecard_data) {
                const liveScorecard = snap.data().scorecard_data as MatchScorecard;
                setMatch(liveScorecard);
              }
            },
            (err) => {
              console.warn('[MatchCenter] Firestore snapshot error:', err);
            }
          );
        } catch (e) {
          console.warn('[MatchCenter] Failed to attach Firestore live listener:', e);
        }
      }
    });

    // 2. Supabase Real-Time Channel (Postgres Changes)
    import('@/infrastructure/auth/supabase').then(async ({ supabase, checkSupabaseConfigured }) => {
      if (!isSubscribed) return;
      if (!checkSupabaseConfigured()) return;
      try {
        supaChannel = supabase
          .channel(`match_live_${matchId}`)
          .on(
            'postgres_changes',
            { event: 'UPDATE', schema: 'public', table: 'matches', filter: `id=eq.${matchId}` },
            (payload) => {
              if (!isSubscribed) return;
              if (payload.new?.scorecard_data) {
                setMatch(payload.new.scorecard_data as MatchScorecard);
              }
            }
          )
          .subscribe();
      } catch (e) {
        console.warn('[MatchCenter] Supabase realtime channel error:', e);
      }
    });

    return () => {
      isSubscribed = false;
      if (unsubFirestore) {
        try {
          unsubFirestore();
        } catch { /* intentional: listener teardown is best-effort */ }
      }
      if (supaChannel) {
        try {
          supaChannel.unsubscribe();
        } catch { /* intentional: listener teardown is best-effort */ }
      }
    };
  }, [matchId, isMatchOngoing]);

  // Sharing (improvement run): canonical match-center link via
  // the shared helper — Web Share first, clipboard fallback,
  // AppToast confirmation. Private matches warn the sharer that
  // the link only opens for them; access rules are unchanged.
  const handleShare = async () => {
    if (!match) return;
    const result = await shareMatchCenterLink(match);
    const message = shareToastMessage(result, t);
    if (message) showAppToast(message);
  };

  const handleSaveVenue = async () => {
    if (!match || !editedVenue.trim()) return;
    const clean = editedVenue.trim();
    // C-4 (bug hunt 2026-11-12): unguarded await, and the editor
    // closed even when the repository returned no update — the UI
    // pretended the save succeeded. Keep the editor open and toast
    // on any failure, mirroring the teams-page save pattern.
    try {
      const updated = await MatchRepository.updateMatchVenue(match.id, clean);
      if (!updated) {
        showAppToast(t('center_err_venue_save_failed', 'Failed to save venue.'), { variant: 'error' });
        return;
      }
      setMatch(updated);
      setIsEditingVenue(false);
    } catch (err: any) {
      console.error('[MatchCenter] Failed to save venue:', err);
      showAppToast(err?.message || t('center_err_venue_save_failed', 'Failed to save venue.'), { variant: 'error' });
    }
  };

  const handleRenamePlayer = async (playerId: string, newName: string): Promise<boolean> => {
    if (!match) return false;
    // C-4 (bug hunt 2026-11-12): both awaits were unguarded — if the
    // save rejected after the in-memory rename, the failure was
    // invisible (no toast, unhandled rejection). Local state is
    // only updated after the save succeeds; failures toast.
    let updated: MatchScorecard;
    let res: { success: boolean; error?: string; oldName?: string; newName?: string };
    try {
      const existingEvents = await MatchRepository.getEventsForMatch(match.id);
      const engine = EventSourcedMatchEngine.fromScorecard(match, existingEvents);
      res = engine.renamePlayer(playerId, newName);
      if (!res.success) {
        showAppToast(res.error || 'Failed to rename player.');
        return false;
      }
      updated = engine.toScorecard();
      await MatchRepository.saveMatchWithEvents(updated, engine.events, 0);
    } catch (err: any) {
      console.error('[MatchCenter] Failed to rename player:', err);
      showAppToast(err?.message || t('center_err_rename_save_failed', 'Failed to save the new name.'), { variant: 'error' });
      return false;
    }
    setMatch(updated);
    setToastMessage(`Player name updated to ${res.newName || newName}`);
    setTimeout(() => setToastMessage(null), 3000);

    if (selectedBatsman && (selectedBatsman.player.id === playerId || playerNameKey(selectedBatsman.player.name) === playerNameKey(res.oldName || ''))) {
      setSelectedBatsman({
        ...selectedBatsman,
        player: { ...selectedBatsman.player, name: res.newName || newName },
      });
    }
    if (selectedBowler && (selectedBowler.bowler.id === playerId || playerNameKey(selectedBowler.bowler.name) === playerNameKey(res.oldName || ''))) {
      setSelectedBowler({
        ...selectedBowler,
        bowler: { ...selectedBowler.bowler, name: res.newName || newName },
      });
    }
    return true;
  };

  const mom = useMemo(() => {
    if (!match) return null;
    return ManOfTheMatchEngine.resolveForMatch(
      match,
      superOverMatch
        ? {
            superOver: {
              innings1: superOverMatch.firstInnings,
              innings2: superOverMatch.secondInnings,
              winner: match.superOverResult?.winner,
            },
          }
        : undefined
    );
  }, [match, superOverMatch]);

  const {
    isGenerating: isExportingPdf,
    downloadPdf,
  } = usePdfDownload();

  const handleDownloadPdf = async () => {
    if (!match) return;
    await downloadPdf(match);
  };

  if (loading) {
    return (
      <div className="max-w-5xl mx-auto py-2.5 sm:p-6 w-full select-none min-w-0">
        <ScoreboardSkeleton />
      </div>
    );
  }

  if (!match) {
    // Wave U1 (#18): a recipient who arrived through a shared link
    // and cannot load the match is almost always looking at a
    // PRIVATE match (owner/scorer-only on the backend) — say so,
    // with the actionable next step, instead of a bare wall. The
    // owner's name is not readable (users docs are owner-only),
    // so the copy points at "the person who sent you this link".
    // Generic entries keep the plain not-found state below.
    if (enteredViaShare && !loadError) {
      return (
        <div className="text-center p-12 space-y-3" data-testid="center-private-share-state">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--muted)]">
            <Lock className="h-7 w-7 text-[var(--muted-foreground)]" aria-hidden="true" />
          </div>
          <h2 className="font-bold text-h3">{t('share_private_title', 'This match is private')}</h2>
          <p className="mx-auto max-w-sm text-caption text-[var(--muted-foreground)]">
            {t('share_private_desc', 'Ask the person who sent you this link to make the match public, or add you as a scorer.')}
          </p>
          <Link href="/" className="inline-block font-bold hover:underline text-emerald-600">
            {t('share_private_home', 'Go home')}
          </Link>
        </div>
      );
    }
    return (
      <div className="text-center p-12 space-y-3">
        <h2 className="font-bold text-h3">{loadError ? t('center_load_error', 'Could Not Load This Match') : t('center_not_found', 'Match Not Found')}</h2>
        {loadError && (
          <p className="text-caption text-[var(--muted-foreground)]">
            {t('center_load_error_body', 'Something went wrong while reading the match from this device.')}
          </p>
        )}
        <Link href="/matches/history" className="font-bold hover:underline text-emerald-600">
          {t('center_back_to_matches', 'Back to Matches')}
        </Link>
      </div>
    );
  }

  const resolveStableBatsman = (inn: InningsData, p: Player, idx: number): Player => {
    const clean = cleanPlayerName(p.name).toLowerCase().replace(/[^a-z0-9]/g, '_');
    return {
      ...p,
      id: (p.id && p.id.trim() !== '') ? p.id : `center-inn-${inn.inningsNumber || 1}-batter-${idx}-${clean || 'player'}`,
      runs: p.runs ?? 0,
      balls: p.balls ?? 0,
      fours: p.fours ?? 0,
      sixes: p.sixes ?? 0,
      dotBalls: p.dotBalls ?? 0,
      ballLog: p.ballLog ?? [],
      bowlersFaced: p.bowlersFaced ?? {},
      runsVsBowler: p.runsVsBowler ?? {},
      battingHand: p.battingHand || 'Right-hand Batsman',
      isDismissed: p.isDismissed ?? false,
    };
  };

  const resolveStableBowler = (inn: InningsData, b: Bowler, idx: number): Bowler => {
    const clean = cleanPlayerName(b.name).toLowerCase().replace(/[^a-z0-9]/g, '_');
    return {
      ...b,
      id: (b.id && b.id.trim() !== '') ? b.id : `center-inn-${inn.inningsNumber || 1}-bowler-${idx}-${clean || 'player'}`,
      ballsBowled: b.ballsBowled ?? 0,
      maidens: b.maidens ?? 0,
      runs: b.runs ?? 0,
      wickets: b.wickets ?? 0,
      overHistory: b.overHistory ?? [],
    };
  };

  const renderInningsScorecard = (inn: InningsData, label: string) => {
    // Only display players who actively batted or have recorded batting data
    const activeBatters = inn.players.filter((p, i) => {
      // 1. Legitimate recorded statistics: faced deliveries
      if (p.balls > 0) return true;
      // 2. Legitimate recorded statistics: scored runs
      if (p.runs > 0) return true;
      // 3. Legitimate recorded statistics: was dismissed (including 0-ball dismissals like run out)
      if (p.isDismissed) return true;
      // 3b. Departed the crease without being out (retired hurt, incl. 0 balls faced)
      if (p.dismissalType) return true;
      // 4. Players who actively batted at the crease during deliveries
      if (inn.totalBalls > 0) {
        const isAtCrease = i === inn.strikerIdx || i === inn.nonStrikerIdx;
        if (isAtCrease && p.name && p.name.trim() !== '' && p.name !== 'Select Player') {
          return true;
        }
      }
      return false;
    });

    // Unbatted players for complete squad profile navigation
    const unbattedPlayers = inn.players.filter((p) => {
      const isBatted = activeBatters.includes(p);
      return !isBatted && p.name && p.name.trim() !== '' && p.name !== 'Select Player';
    });

    // Only display bowlers who actually bowled or have recorded bowling data
    const activeBowlers = inn.bowlers.filter(
      (b) => b.ballsBowled > 0 || b.runs > 0 || b.wickets > 0
    );

    const getStableBatsman = (p: Player, idx: number): Player =>
      resolveStableBatsman(inn, p, idx);

    const getStableBowler = (b: Bowler, idx: number): Bowler =>
      resolveStableBowler(inn, b, idx);

    return (
      <div className="space-y-4 w-full min-w-0">
        {/* Batting Card */}
        <div className="floating-card shadow-elev1 overflow-hidden w-full min-w-0">
          <div className="bg-[var(--muted)] border-b border-[var(--border)] flex items-center justify-between p-3.5 sm:p-4 gap-2 min-w-0">
            <span className="font-extrabold text-body-small leading-none truncate">{label} — {t('batting', 'Batting')}</span>
            <span className="font-bold num-font text-body-small leading-none shrink-0">
              {inn.totalRuns} - {inn.totalWickets} ({inn.oversString} ov)
            </span>
          </div>

          <div className="overflow-x-auto table-scroll-container w-full">
            <table className="text-caption w-full min-w-full sm:min-w-[480px] border-collapse">
              <thead className="bg-muted/50 font-bold uppercase border-b border-[var(--border)] text-[var(--muted-foreground)]">
                <tr>
                  <th className="py-2.5 px-2.5 sm:px-3 text-left align-middle min-w-[100px]">{t('center_batsman', 'Batsman')}</th>
                  <th className="hidden sm:table-cell py-2.5 px-3 text-left align-middle">{t('center_dismissal', 'Dismissal')}</th>
                  <th className="py-2.5 px-1.5 sm:px-2 text-right align-middle w-9 sm:w-12">R</th>
                  <th className="py-2.5 px-1.5 sm:px-2 text-right align-middle w-9 sm:w-12">B</th>
                  <th className="py-2.5 px-1.5 sm:px-2 text-right align-middle w-9 sm:w-12">4s</th>
                  <th className="py-2.5 px-1.5 sm:px-2 text-right align-middle w-9 sm:w-12">6s</th>
                  <th className="py-2.5 px-2 sm:px-3 text-right align-middle w-12 sm:w-16">SR</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)] num-font">
                {activeBatters.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-4 text-center italic text-[var(--muted-foreground)] text-caption">
                      {t('center_no_batting_data', 'No batting data recorded')}
                    </td>
                  </tr>
                ) : (
                  activeBatters.map((p, i) => {
                    const stableBatter = getStableBatsman(p, i);
                    let dismissal = 'not out*';
                    if (p.isDismissed) {
                      dismissal = p.dismissalText || p.dismissalType || 'out';
                    } else if (p.dismissalType === 'Retire Hurt' || p.dismissalType === 'Retired Hurt') {
                      dismissal = 'retired hurt (not out)';
                    }

                    const handleOpenBatter = () => {
                      setSelectedBatsman({
                        player: stableBatter,
                        battingPosition: inn.players.indexOf(p) + 1,
                        partnerships: inn.pastPartnerships,
                        fallOfWickets: inn.fallOfWickets,
                      });
                    };

                    return (
                      <tr
                        key={stableBatter.id || i}
                        onClick={handleOpenBatter}
                        className="hover:bg-muted/50 cursor-pointer transition-colors group"
                        title={t('center_view_batsman', 'Click to view batsman profile & metrics')}
                      >
                        <td className="font-bold group-hover:text-emerald-500 transition-colors px-2.5 sm:px-3 py-2.5 text-body-small align-middle text-left">
                          <div className="flex flex-col justify-center min-w-0">
                            <div className="flex items-center gap-1 min-w-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleOpenBatter();
                                }}
                                className="truncate hover:underline text-left cursor-pointer focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 rounded-xs touch-manipulation font-bold text-[var(--foreground)] group-hover:text-emerald-500"
                                title={`Click to view ${cleanPlayerName(stableBatter.name)} profile & metrics`}
                                aria-label={`View profile for batsman ${cleanPlayerName(stableBatter.name)}`}
                              >
                                {cleanPlayerName(stableBatter.name)}
                              </button>
                              <span className="opacity-0 group-hover:opacity-100 transition-opacity font-normal text-emerald-500 shrink-0 select-none">
                                ↗
                              </span>
                            </div>
                            <span className="sm:hidden font-normal italic font-sans truncate text-[var(--muted-foreground)] text-xs sm:text-caption max-w-[140px]">
                              {dismissal}
                            </span>
                          </div>
                        </td>
                        <td className="hidden sm:table-cell italic font-sans py-2.5 px-3 text-caption align-middle text-left">
                          {dismissal}
                        </td>
                        <td className="font-black px-1.5 sm:px-2 py-2.5 text-body-small align-middle text-right text-[var(--foreground)]">
                          {p.runs}
                        </td>
                        <td className="px-1.5 sm:px-2 py-2.5 text-caption align-middle text-right text-[var(--muted-foreground)]">
                          {p.balls}
                        </td>
                        <td className="px-1.5 sm:px-2 py-2.5 text-caption align-middle text-right text-[var(--muted-foreground)]">
                          {p.fours}
                        </td>
                        <td className="px-1.5 sm:px-2 py-2.5 text-caption align-middle text-right text-[var(--muted-foreground)]">
                          {p.sixes}
                        </td>
                        <td className="font-bold px-2 sm:px-3 py-2.5 text-caption align-middle text-right text-[var(--foreground)]">
                          {strikeRate(p.runs, p.balls).toFixed(1)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="bg-muted/30 border-t border-[var(--border)] flex items-center justify-between text-caption p-3 gap-2 min-w-0">
            <span className="font-medium text-[var(--muted-foreground)] shrink-0">{t('center_extras', 'Extras:')}</span>
            <span className="font-bold num-font text-[var(--foreground)] text-right truncate">
              {inn.wideRuns + inn.nbRuns + inn.byeRuns + inn.lbRuns + inn.penaltyRuns} (w {inn.wideRuns}, nb {inn.nbRuns}, b {inn.byeRuns}, lb {inn.lbRuns})
            </span>
          </div>

          {unbattedPlayers.length > 0 && (
            <div className="px-4 py-3 border-t border-[var(--border)] bg-[var(--card)] text-caption">
              <span className="font-bold text-[var(--muted-foreground)] uppercase mr-1.5">
                {t('center_yet_to_bat_label', 'Yet to bat:')}
              </span>
              <span className="text-[var(--foreground)] font-medium">
                {unbattedPlayers.map((p, uIdx) => {
                  const stableBatter = getStableBatsman(p, activeBatters.length + uIdx);
                  return (
                    <button
                      key={stableBatter.id || `unbatted-${uIdx}`}
                      type="button"
                      onClick={() =>
                        setSelectedBatsman({
                          player: stableBatter,
                          battingPosition: inn.players.indexOf(p) + 1,
                          partnerships: inn.pastPartnerships,
                          fallOfWickets: inn.fallOfWickets,
                        })
                      }
                      className="hover:underline hover:text-emerald-600 dark:hover:text-emerald-400 font-medium cursor-pointer inline bg-transparent border-0 p-0 text-inherit text-left touch-manipulation"
                      title={`Click to view ${cleanPlayerName(p.name)} profile & metrics`}
                      aria-label={`View profile for batsman ${cleanPlayerName(p.name)}`}
                    >
                      {cleanPlayerName(p.name)}{uIdx < unbattedPlayers.length - 1 ? ', ' : ''}
                    </button>
                  );
                })}
              </span>
            </div>
          )}
        </div>

        {/* Bowling Card */}
        <div className="floating-card shadow-elev1 overflow-hidden w-full min-w-0">
          <div className="bg-[var(--muted)] border-b border-[var(--border)] flex items-center justify-between p-3.5 sm:p-4">
            <span className="font-extrabold text-body-small leading-none truncate">{inn.bowlingTeam} — Bowling</span>
          </div>

          <div className="overflow-x-auto table-scroll-container w-full">
            <table className="text-caption w-full min-w-full sm:min-w-[440px] border-collapse">
              <thead className="bg-muted/50 font-bold uppercase border-b border-[var(--border)] text-[var(--muted-foreground)]">
                <tr>
                  <th className="py-2.5 px-2.5 sm:px-3 text-left align-middle min-w-[100px]">{t('center_bowler', 'Bowler')}</th>
                  <th className="py-2.5 px-1.5 sm:px-2 text-center align-middle w-9 sm:w-12">
                    <span className="sm:hidden">O</span>
                    <span className="hidden sm:inline">{t('overs', 'Overs')}</span>
                  </th>
                  <th className="py-2.5 px-1.5 sm:px-2 text-center align-middle w-9 sm:w-12">
                    <span className="sm:hidden">M</span>
                    <span className="hidden sm:inline">{t('center_maidens', 'Maidens')}</span>
                  </th>
                  <th className="py-2.5 px-1.5 sm:px-2 text-center align-middle w-9 sm:w-12">
                    <span className="sm:hidden">R</span>
                    <span className="hidden sm:inline">{t('runs', 'Runs')}</span>
                  </th>
                  <th className="py-2.5 px-1.5 sm:px-2 text-center align-middle w-9 sm:w-12">
                    <span className="sm:hidden">W</span>
                    <span className="hidden sm:inline">{t('center_wickets', 'Wickets')}</span>
                  </th>
                  <th className="py-2.5 px-2 sm:px-3 text-right align-middle w-12 sm:w-16">
                    <span className="sm:hidden">Eco</span>
                    <span className="hidden sm:inline">{t('center_econ', 'Econ')}</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)] num-font">
                {activeBowlers.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-4 text-center italic text-[var(--muted-foreground)] text-caption">
                      {t('center_no_bowling_data', 'No bowling data recorded')}
                    </td>
                  </tr>
                ) : (
                  activeBowlers.map((b, i) => {
                    const stableBowler = getStableBowler(b, i);
                    const handleOpenBowler = () => {
                      setSelectedBowler({
                        bowler: stableBowler,
                        fallOfWickets: inn.fallOfWickets,
                      });
                    };

                    return (
                      <tr
                        key={stableBowler.id || i}
                        onClick={handleOpenBowler}
                        className="hover:bg-muted/50 cursor-pointer transition-colors group"
                        title={t('center_view_bowler', 'Click to view bowler profile & spell stats')}
                      >
                        <td className="font-bold group-hover:text-blue-500 transition-colors px-2.5 sm:px-3 py-2.5 text-body-small align-middle text-left">
                          <div className="flex items-center gap-1 min-w-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleOpenBowler();
                              }}
                              className="truncate hover:underline text-left cursor-pointer focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 rounded-xs touch-manipulation font-bold text-[var(--foreground)] group-hover:text-blue-500"
                              title={`Click to view ${cleanPlayerName(stableBowler.name)} profile & spell stats`}
                              aria-label={`View profile for bowler ${cleanPlayerName(stableBowler.name)}`}
                            >
                              {cleanPlayerName(stableBowler.name)}
                            </button>
                            <span className="opacity-0 group-hover:opacity-100 transition-opacity font-normal text-blue-500 shrink-0 select-none">
                              ↗
                            </span>
                          </div>
                        </td>
                      <td className="font-bold px-1.5 sm:px-2 py-2.5 text-caption align-middle text-center text-[var(--foreground)]">
                        {Math.floor(b.ballsBowled / 6)}.{b.ballsBowled % 6}
                      </td>
                      <td className="px-1.5 sm:px-2 py-2.5 text-caption align-middle text-center text-[var(--muted-foreground)]">
                        {b.maidens}
                      </td>
                      <td className="font-black px-1.5 sm:px-2 py-2.5 text-caption align-middle text-center text-[var(--foreground)]">
                        {b.runs}
                      </td>
                      <td className="font-black px-1.5 sm:px-2 py-2.5 text-body-small align-middle text-center text-blue-600 dark:text-blue-400">
                        {b.wickets}
                      </td>
                      <td className="font-bold px-2 sm:px-3 py-2.5 text-caption align-middle text-right text-[var(--foreground)]">
                        {economyRate(b.runs, b.ballsBowled).toFixed(2)}
                      </td>
                    </tr>
                  );
                })
              )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Fall of Wickets */}
        {inn.fallOfWickets && inn.fallOfWickets.length > 0 && (
          <div className="bg-[var(--card)] border border-[var(--border)] shadow-elev1 rounded-2xl p-4 text-caption space-y-2 w-full min-w-0">
            <span className="font-bold uppercase tracking-wider text-[var(--muted-foreground)] block">
              {t('center_fall_of_wickets', 'Fall of Wickets')}
            </span>
            <div className="flex flex-wrap gap-2 sm:gap-2 pt-1 items-center">
              {inn.fallOfWickets.map((f, i) => {
                const victimPlayer = inn.players.find(
                  (pl) =>
                    (pl.id && f.playerId && pl.id === f.playerId) ||
                    playerNameKey(pl.name) === playerNameKey(f.player)
                );
                return (
                  <button
                    key={i}
                    type="button"
                    onClick={() => {
                      const batter = victimPlayer
                        ? getStableBatsman(victimPlayer, inn.players.indexOf(victimPlayer))
                        : getStableBatsman(
                            {
                              id: `center-inn-${inn.inningsNumber || 1}-fow-${i}-${cleanPlayerName(f.player).toLowerCase().replace(/[^a-z0-9]/g, '_')}`,
                              name: f.player,
                              battingHand: 'Right-hand Batsman',
                              runs: 0,
                              balls: 0,
                              fours: 0,
                              sixes: 0,
                              dotBalls: 0,
                              ballLog: [],
                              bowlersFaced: {},
                              runsVsBowler: {},
                              isDismissed: true,
                              dismissalText: `Dismissed (${f.wicket}-${f.score}, ${f.over} ov)`,
                            },
                            99
                          );
                      setSelectedBatsman({
                        player: batter,
                        battingPosition: victimPlayer ? inn.players.indexOf(victimPlayer) + 1 : undefined,
                        partnerships: inn.pastPartnerships,
                        fallOfWickets: inn.fallOfWickets,
                      });
                    }}
                    className="inline-flex items-center truncate bg-[var(--muted)] hover:bg-[var(--border)] border border-[var(--border)] font-semibold transition-colors cursor-pointer max-w-full px-2.5 sm:px-3 py-1.5 rounded-lg text-left gap-1"
                    title={`Click to view ${cleanPlayerName(f.player)} profile`}
                  >
                    <b className="text-red-500 leading-none shrink-0">{f.wicket}-{f.score}</b>
                    <span className="leading-none text-[var(--muted-foreground)] truncate">({cleanPlayerName(f.player)}, {f.over} ov)</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="max-w-5xl xl:max-w-6xl mx-auto space-y-4 sm:space-y-5 w-full min-w-0 px-2 sm:px-0 pb-safe pb-8">
      {/* ── COMPACT INLINE iOS HEADER ── */}
      <div className="flex items-center justify-between gap-2 min-w-0 flex-wrap py-0.5">
        <div className="flex items-center gap-2 min-w-0">
          <BackButton
            fallbackUrl="/matches/history"
            showLabel={false}
            title={t('center_back_history', 'Back to Match History')}
            size="sm"
          />
          <h1 className="font-extrabold text-base sm:text-lg tracking-tight text-[var(--foreground)] truncate leading-none">
            {language === 'bn' ? t('match_details') : 'Match Details'}
          </h1>
        </div>

        <div className="flex items-center gap-2 sm:gap-2 flex-wrap ml-auto">
          {match.status === 'ONGOING' && (
            <Link
              href={`/matches/score/${match.id}`}
              className="bg-emerald-600 hover:bg-emerald-500 font-bold inline-flex items-center px-2.5 sm:px-3 py-1.5 rounded-xl text-caption min-h-[44px] text-white leading-none shadow-elev2"
            >
              {t('center_resume_scorer', 'Resume Scorer')}
            </Link>
          )}

          <button
            type="button"
            onClick={handleShare}
            aria-label={t('center_share_label', 'Share Live Match Score')}
            className="inline-flex items-center bg-[var(--muted)] hover:bg-[var(--border)] font-bold gap-2 px-2.5 sm:px-3 py-1.5 rounded-xl min-h-[44px] text-caption text-[var(--foreground)] leading-none border border-border/50 cursor-pointer"
          >
            <Share2 className="text-emerald-600 w-3.5 h-3.5 shrink-0" />
            <span className="leading-none">{t('center_share', 'Share')}</span>
          </button>

          <RematchButton
            match={match}
            className="inline-flex items-center bg-[var(--muted)] hover:bg-[var(--border)] font-bold gap-2 px-2.5 sm:px-3 py-1.5 rounded-xl min-h-[44px] text-caption text-[var(--foreground)] leading-none border border-border/50 cursor-pointer [&>svg]:text-emerald-600 [&>svg]:w-3.5 [&>svg]:h-3.5"
          />

          <button
            type="button"
            onClick={handleDownloadPdf}
            disabled={isExportingPdf}
            aria-busy={isExportingPdf}
            className="inline-flex items-center bg-[var(--muted)] hover:bg-[var(--border)] disabled:opacity-50 font-bold gap-2 px-2.5 sm:px-3 py-1.5 rounded-xl min-h-[44px] text-caption text-[var(--foreground)] leading-none border border-border/50 cursor-pointer"
          >
            <FileText className="text-emerald-600 w-3.5 h-3.5 shrink-0" />
            <span className="leading-none">{isExportingPdf ? t('center_generating', 'Generating...') : <><span className="hidden xs:inline">{t('center_download', 'Download')} </span>PDF</>}</span>
          </button>
        </div>
      </div>

      {/* Hero Match Center Scoreboard Banner (Side-by-Side Teams on Mobile & Desktop) */}
      <div className="bg-gradient-to-br from-slate-900 via-slate-800 to-emerald-950 shadow-elev1 border border-white/10 rounded-2xl sm:rounded-3xl text-white p-4 sm:p-6 md:p-8 space-y-3 sm:space-y-4 overflow-hidden min-w-0">
        <div className="flex items-center justify-between font-bold uppercase tracking-wider text-caption gap-2 min-w-0">
          <span className="truncate min-w-0 flex-1 leading-none">{match.venue || t('center_venue_not_set', 'Venue not set')} • {match.totalOvers} {t('overs', 'Overs')}</span>
          {match.status === 'ONGOING' ? (
            <span className="bg-red-500/20 text-red-300 border border-red-500/30 shrink-0 py-1 px-2.5 rounded-full text-sm font-black leading-none inline-flex items-center gap-2 whitespace-nowrap">
              <span className="w-2 h-2 rounded-full bg-red-400 animate-ping inline-block" />
              {t('center_live_sync', 'LIVE SYNC')}
            </span>
          ) : (
            <span className="bg-white/10 shrink-0 py-1 px-2.5 rounded-full text-caption leading-none inline-flex items-center whitespace-nowrap">
              {match.status}
            </span>
          )}
        </div>

        {/* ── Two Teams Side-by-Side (TEAM A vs TEAM B) ── */}
        <div className="grid grid-cols-2 gap-3 sm:gap-6 pt-1 sm:pt-2 items-stretch min-w-0">
          {/* Innings 1 */}
          {match.firstInnings && (
            <div className="flex flex-col justify-between gap-2 h-full min-w-0 border-r border-white/10 pr-2 sm:pr-4">
              <div className="flex items-center font-bold gap-2 text-caption min-h-[22px] min-w-0">
                <TeamBadgeIcon type="home" size="xs" />
                <span className="truncate leading-none text-white/90">{match.firstInnings.team}</span>
              </div>
              <div className="font-black num-font inline-flex items-baseline leading-none">
                <span className="text-2xl xs:text-3xl sm:text-display font-black leading-none">{match.firstInnings.totalRuns}</span>
                <span className="text-base xs:text-lg sm:text-xl font-light text-white/50 px-0.5 leading-none">/</span>
                <span className="text-lg xs:text-xl sm:text-2xl font-bold text-white/80 leading-none">{match.firstInnings.totalWickets}</span>
              </div>
              <span className="text-caption font-semibold text-white/70 leading-none block truncate">
                {match.firstInnings.oversString} {t('overs', 'Overs')}
              </span>
            </div>
          )}

          {/* Innings 2 */}
          {match.secondInnings ? (
            <div className="flex flex-col justify-between gap-2 h-full min-w-0 pl-1 sm:pl-2">
              <div className="flex items-center font-bold gap-2 text-caption min-h-[22px] min-w-0">
                <TeamBadgeIcon type="away" size="xs" />
                <span className="truncate leading-none text-white/90">{match.secondInnings.team}</span>
              </div>
              <div className="font-black num-font inline-flex items-baseline leading-none">
                <span className="text-2xl xs:text-3xl sm:text-display font-black leading-none">{match.secondInnings.totalRuns}</span>
                <span className="text-base xs:text-lg sm:text-xl font-light text-white/50 px-0.5 leading-none">/</span>
                <span className="text-lg xs:text-xl sm:text-2xl font-bold text-white/80 leading-none">{match.secondInnings.totalWickets}</span>
              </div>
              <span className="text-caption font-semibold text-white/70 leading-none block truncate">
                {match.secondInnings.oversString} {t('overs', 'Overs')}
              </span>
            </div>
          ) : (
            <div className="flex flex-col justify-between gap-2 h-full min-w-0 pl-1 sm:pl-2 opacity-60">
              <div className="flex items-center font-bold gap-2 text-caption min-h-[22px] min-w-0">
                <TeamBadgeIcon type="away" size="xs" />
                <span className="truncate leading-none text-white/90">
                  {match.firstInnings?.team === match.teamA ? match.teamB : match.teamA}
                </span>
              </div>
              <div className="font-black num-font inline-flex items-baseline leading-none">
                <span className="text-lg xs:text-xl sm:text-2xl font-bold text-white/80 leading-none">{t('center_yet_to_bat', 'Yet to bat')}</span>
              </div>
              <span className="text-caption font-semibold text-white/70 leading-none block truncate">
                0.0 {t('overs', 'Overs')}
              </span>
            </div>
          )}
        </div>

        {/* Result Text & Chase Target */}
        <div className="border-t border-white/10 font-extrabold text-body-small pt-3 leading-normal flex items-center justify-between gap-2 flex-wrap min-w-0">
          <span className="truncate min-w-0 flex-1">{match.result || (match.winner ? `${match.winner} ${t('center_won', 'won')}` : t('center_in_progress', 'Match in progress'))}</span>
          {match.advancedSettings?.matchType === 'CHASE' && match.targetScore && (
            <span className="text-caption text-white/70 font-semibold shrink-0 whitespace-nowrap">
              {t('target', 'Target')}: {match.targetScore}
            </span>
          )}
        </div>
      </div>

      {/* Man of the Match Hero Badge */}
      {mom && (
        <div className="bg-gradient-to-r from-amber-500/15 via-amber-500/5 to-transparent border border-amber-500/30 flex flex-col p-3.5 sm:p-4 rounded-2xl gap-3 min-w-0 overflow-hidden">
          <div className="flex items-center justify-between gap-3 w-full">
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <div className="bg-amber-500/20 border border-amber-500/40 flex items-center justify-center shadow-md shadow-amber-500/10 shrink-0 rounded-xl w-11 h-11 sm:w-12 sm:h-12 p-1">
                <RevealImg index={0}
                  src="/assets/illustrations/man_of_match.png"
                  alt=""
                  aria-hidden="true"
                  className="object-contain drop-shadow w-full h-full"
                />
              </div>
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center gap-2">
                  <span className="font-bold uppercase tracking-wider dark:text-amber-400 text-amber-600 text-xs sm:text-caption leading-none block">
                    {t('center_mom', 'Man of the Match')}
                  </span>
                  {mom.confidence !== undefined && (
                    <span className="text-xs px-1.5 py-0.5 rounded-full font-bold bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30 leading-none">
                      {Math.round(mom.confidence * 100)}% {t('center_conf', 'Conf')}
                    </span>
                  )}
                </div>
                <h4 className="font-black tracking-tight truncate text-body leading-snug">
                  {mom.name} ({mom.role})
                </h4>
                <p className="truncate text-caption leading-none text-[var(--muted-foreground)]">
                  {mom.balls > 0 ? `${mom.runs} (${mom.balls}b)` : ''}
                  {mom.balls > 0 && mom.ballsBowled > 0 ? ' • ' : ''}
                  {mom.ballsBowled > 0 ? `${mom.wickets}/${mom.bowlingRuns} (${(mom.ballsBowled / 6).toFixed(1)} ov)` : ''}
                  {mom.balls === 0 && mom.ballsBowled === 0 ? t('center_impact_player', 'Match Impact Player') : ''}
                </p>
              </div>
            </div>
            <div className="shrink-0 text-right flex flex-col justify-center space-y-0.5 pl-1">
              <span className="text-xs sm:text-caption leading-none text-[var(--muted-foreground)] font-semibold block">
                {t('center_impact', 'Impact')}
              </span>
              <div className="font-black num-font text-base sm:text-h3 leading-tight text-amber-600 dark:text-amber-400 whitespace-nowrap">
                {mom.finalScore !== undefined ? mom.finalScore : mom.totalPoints} {t('center_pts', 'pts')}
              </div>
            </div>
          </div>

          {/* Breakdown and AI context */}
          {mom.breakdown && (
            <div className="grid grid-cols-2 xs:grid-cols-3 sm:grid-cols-5 gap-2 pt-2 border-t border-amber-500/20 text-sm">
              <div className="bg-amber-500/10 rounded-lg p-1.5 text-center">
                <span className="block text-[var(--muted-foreground)] font-medium text-xs">{t('batting', 'Batting')}</span>
                <span className="font-black text-amber-600 dark:text-amber-400">{mom.breakdown.battingImpact}</span>
              </div>
              <div className="bg-amber-500/10 rounded-lg p-1.5 text-center">
                <span className="block text-[var(--muted-foreground)] font-medium text-xs">{t('bowling', 'Bowling')}</span>
                <span className="font-black text-amber-600 dark:text-amber-400">{mom.breakdown.bowlingImpact}</span>
              </div>
              <div className="bg-amber-500/10 rounded-lg p-1.5 text-center">
                <span className="block text-[var(--muted-foreground)] font-medium text-xs">{t('center_fielding', 'Fielding')}</span>
                <span className="font-black text-amber-600 dark:text-amber-400">{mom.breakdown.fieldingImpact}</span>
              </div>
              <div className="bg-amber-500/10 rounded-lg p-1.5 text-center">
                <span className="block text-[var(--muted-foreground)] font-medium text-xs">{t('center_pressure', 'Pressure')}</span>
                <span className="font-black text-amber-600 dark:text-amber-400">{mom.breakdown.pressureImpact}</span>
              </div>
              <div className="bg-amber-500/10 rounded-lg p-1.5 text-center">
                <span className="block text-[var(--muted-foreground)] font-medium text-xs">{t('center_result', 'Result')}</span>
                <span className="font-black text-amber-600 dark:text-amber-400">{mom.breakdown.resultImpact}</span>
              </div>
            </div>
          )}

          {mom.reason && (
            <div className="bg-amber-500/5 rounded-xl p-2.5 border border-amber-500/20 text-caption leading-relaxed text-[var(--foreground)]">
              <p className="line-clamp-2">
                <span className="font-bold text-amber-600 dark:text-amber-400">{t('center_ai_analysis', 'AI Analysis:')} </span>
                {mom.reason}
              </p>
            </div>
          )}
        </div>
      )}

      {/* Tabs Switcher */}
      <div className="flex border-b border-[var(--border)] font-bold overflow-x-auto no-scrollbar gap-4 sm:gap-6 text-body-small min-w-0">
        <button
          onClick={() => setActiveTab('scorecard')}
          className={`pb-2.5 sm:pb-3 border-b-2 whitespace-nowrap min-h-[40px] transition-colors leading-none inline-flex items-center ${
            activeTab === 'scorecard'
              ? 'border-emerald-600 text-emerald-600 dark:text-emerald-400'
              : 'border-transparent text-[var(--muted-foreground)]'
          }`}
        >
          {t('center_scorecard', 'Scorecard')}
        </button>

        <button
          onClick={() => setActiveTab('partnerships')}
          className={`pb-2.5 sm:pb-3 border-b-2 whitespace-nowrap min-h-[40px] transition-colors leading-none inline-flex items-center ${
            activeTab === 'partnerships'
              ? 'border-emerald-600 text-emerald-600 dark:text-emerald-400'
              : 'border-transparent text-[var(--muted-foreground)]'
          }`}
        >
          {t('center_partnerships', 'Partnerships')}
        </button>

        <button
          onClick={() => setActiveTab('info')}
          className={`pb-2.5 sm:pb-3 border-b-2 whitespace-nowrap min-h-[40px] transition-colors leading-none inline-flex items-center ${
            activeTab === 'info'
              ? 'border-emerald-600 text-emerald-600 dark:text-emerald-400'
              : 'border-transparent text-[var(--muted-foreground)]'
          }`}
        >
          {t('center_match_info', 'Match Info')}
        </button>
      </div>

      {/* Tab 1: Full Scorecards */}
      {activeTab === 'scorecard' && (
        <div className="space-y-5 sm:space-y-6 w-full min-w-0">
          {match.firstInnings && renderInningsScorecard(match.firstInnings, match.firstInnings.team)}
          {match.secondInnings && renderInningsScorecard(match.secondInnings, match.secondInnings.team)}
        </div>
      )}

      {/* Tab 2: Partnerships */}
      {activeTab === 'partnerships' && (
        <div className="space-y-4 w-full min-w-0">
          {[match.firstInnings, match.secondInnings].filter(Boolean).map((inn, idx) => (
            <div key={idx} className="bg-[var(--card)] border border-[var(--border)] shadow-elev1 p-4 sm:p-5 rounded-2xl space-y-3 w-full min-w-0 overflow-hidden">
              <h4 className="font-extrabold text-body-small truncate">{inn!.team} {t('center_partnerships', 'Partnerships')}</h4>
              <div className="space-y-2">
                {inn!.pastPartnerships.length === 0 ? (
                  <p className="italic text-caption text-[var(--muted-foreground)]">{t('center_no_partnerships', 'No partnerships completed yet.')}</p>
                ) : (
                  inn!.pastPartnerships.map((p, i) => (
                    <div key={i} className="bg-[var(--muted)] flex items-center justify-between p-3 rounded-xl text-caption gap-2 min-w-0">
                      <div className="flex items-center min-w-0 gap-2 flex-1">
                        <img
                          src="/assets/illustrations/running.png"
                          alt=""
                          aria-hidden="true"
                          className="object-contain shrink-0 w-4 h-4"
                        />
                        <span className="font-bold truncate">
                          <button
                            type="button"
                            onClick={() => {
                              const b1 = inn!.players.find(
                                (pl) => playerNameKey(pl.name) === playerNameKey(p.batter1)
                              );
                              if (b1) {
                                setSelectedBatsman({
                                  player: resolveStableBatsman(inn!, b1, inn!.players.indexOf(b1)),
                                  battingPosition: inn!.players.indexOf(b1) + 1,
                                  partnerships: inn!.pastPartnerships,
                                  fallOfWickets: inn!.fallOfWickets,
                                });
                              }
                            }}
                            className="hover:underline hover:text-emerald-500 cursor-pointer text-left"
                            title={`Click to view ${cleanPlayerName(p.batter1)} profile`}
                          >
                            {cleanPlayerName(p.batter1)}
                          </button>
                          {' & '}
                          <button
                            type="button"
                            onClick={() => {
                              const b2 = inn!.players.find(
                                (pl) => playerNameKey(pl.name) === playerNameKey(p.batter2)
                              );
                              if (b2) {
                                setSelectedBatsman({
                                  player: resolveStableBatsman(inn!, b2, inn!.players.indexOf(b2)),
                                  battingPosition: inn!.players.indexOf(b2) + 1,
                                  partnerships: inn!.pastPartnerships,
                                  fallOfWickets: inn!.fallOfWickets,
                                });
                              }
                            }}
                            className="hover:underline hover:text-emerald-500 cursor-pointer text-left"
                            title={`Click to view ${cleanPlayerName(p.batter2)} profile`}
                          >
                            {cleanPlayerName(p.batter2)}
                          </button>
                        </span>
                      </div>
                      <span className="font-black num-font shrink-0 text-caption leading-none whitespace-nowrap">{p.runs} {t('runs', 'runs')} ({p.balls}b)</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Tab 3: Match Info */}
      {activeTab === 'info' && (
        <div className="bg-[var(--card)] border border-[var(--border)] shadow-elev1 p-4 sm:p-5 rounded-2xl space-y-3 text-body-small w-full min-w-0 overflow-hidden">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4 items-start min-w-0">
            <div className="flex flex-col justify-start min-w-0">
              <span className="font-semibold text-caption text-[var(--muted-foreground)] leading-none truncate">{t('center_toss', 'Toss')}</span>
              <p className="font-bold mt-1 text-body-small leading-snug break-words">{match.tossWinner} opted to {match.tossDecision}</p>
            </div>
            <div className="flex flex-col justify-start min-w-0">
              <div className="flex items-center justify-between gap-1">
                <span className="font-semibold text-caption text-[var(--muted-foreground)] leading-none truncate">{t('center_venue', 'Venue')}</span>
                {!isEditingVenue && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditedVenue(match.venue || '');
                      setIsEditingVenue(true);
                    }}
                    className="text-sm text-emerald-600 dark:text-emerald-400 font-bold p-0.5 hover:underline"
                    title={t('newm_edit_ground_name', 'Edit ground name')}
                  >
                    {t('teams_edit', 'Edit')}
                  </button>
                )}
              </div>
              {isEditingVenue ? (
                <div className="flex flex-col gap-2 mt-1 w-full">
                  <input
                    type="text"
                    value={editedVenue}
                    onChange={(e) => setEditedVenue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSaveVenue();
                      if (e.key === 'Escape') setIsEditingVenue(false);
                    }}
                    className="input-field w-full min-h-[44px] px-3.5 text-base text-[var(--foreground)] shadow-inset focus:shadow-elev1"
                    placeholder={t('center_enter_ground', 'Enter ground name')}
                    aria-label={t('center_enter_ground', 'Enter ground name')}
                    autoComplete="off"
                    autoFocus
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleSaveVenue}
                      className="min-h-[44px] px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm shadow-xs"
                    >
                      {t('newm_save', 'Save')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsEditingVenue(false)}
                      className="min-h-[44px] px-3 rounded-lg text-sm font-bold text-[var(--muted-foreground)] hover:bg-[var(--muted)]"
                    >
                      {t('newm_cancel', 'Cancel')}
                    </button>
                  </div>
                </div>
              ) : (
                <p className="font-bold mt-1 text-body-small leading-snug break-words">{match.venue || 'Venue not set'}</p>
              )}
            </div>
            <div className="flex flex-col justify-start min-w-0">
              <span className="font-semibold text-caption text-[var(--muted-foreground)] leading-none truncate">{t('overs', 'Overs')}</span>
              <p className="font-bold mt-1 text-body-small leading-snug break-words">{match.totalOvers} {t('center_overs_per_side', 'Overs per side')}</p>
            </div>
            <div className="flex flex-col justify-start min-w-0">
              <span className="font-semibold text-caption text-[var(--muted-foreground)] leading-none truncate">{t('center_players', 'Players')}</span>
              <p className="font-bold mt-1 text-body-small leading-snug break-words">{match.advancedSettings?.players || 11} {t('center_per_team', 'per team')}</p>
            </div>
          </div>
        </div>
      )}

      {/* ── CHARTS (worm + manhattan, from recorded over logs) ── */}
      {chartSeries.hasData && (
        <div className="mt-6 space-y-4">
          <h3 className="font-black text-card-title text-[var(--foreground)]">
            {t('match_charts', 'Charts')}
          </h3>
          <div className="bg-[var(--card)] border border-[var(--border)] shadow-elev1 rounded-2xl p-4">
            <p className="text-caption font-bold text-[var(--muted-foreground)] uppercase tracking-wider pb-2">
              {t('chart_worm_title', 'Runs Progression')}
            </p>
            <WormChart
              series={[
                ...(match.firstInnings
                  ? [{ label: match.firstInnings.team, points: chartSeries.first }]
                  : []),
                ...(match.secondInnings
                  ? [{ label: match.secondInnings.team, points: chartSeries.second }]
                  : []),
              ]}
              target={
                match.secondInnings && match.firstInnings
                  ? match.firstInnings.totalRuns + 1
                  : undefined
              }
              emptyLabel={t('chart_no_over_data', 'No over-by-over data recorded for this match.')}
            />
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            {match.firstInnings && chartSeries.first.length > 0 && (
              <div className="bg-[var(--card)] border border-[var(--border)] shadow-elev1 rounded-2xl p-4">
                <ManhattanChart
                  series={chartSeries.first}
                  label={`${match.firstInnings.team} — ${t('chart_manhattan_title', 'Runs per Over')}`}
                  emptyLabel={t('chart_no_over_data_innings', 'No over-by-over data recorded for this innings.')}
                />
              </div>
            )}
            {match.secondInnings && chartSeries.second.length > 0 && (
              <div className="bg-[var(--card)] border border-[var(--border)] shadow-elev1 rounded-2xl p-4">
                <ManhattanChart
                  series={chartSeries.second}
                  label={`${match.secondInnings.team} — ${t('chart_manhattan_title', 'Runs per Over')}`}
                  emptyLabel={t('chart_no_over_data_innings', 'No over-by-over data recorded for this innings.')}
                />
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── BATSMAN & BOWLER PROFILE MODALS ── */}
      <BatsmanProfileModal
        player={selectedBatsman?.player || null}
        isOpen={!!selectedBatsman}
        onClose={() => setSelectedBatsman(null)}
        battingPosition={selectedBatsman?.battingPosition}
        partnerships={selectedBatsman?.partnerships}
        fallOfWickets={selectedBatsman?.fallOfWickets}
        bowlerNamesById={bowlerNamesById([match?.firstInnings, match?.secondInnings])}
        onRenamePlayer={handleRenamePlayer}
        matchContext={`${match.teamA} vs ${match.teamB}`}
      />

      <BowlerProfileModal
        bowler={selectedBowler?.bowler || null}
        isOpen={!!selectedBowler}
        onClose={() => setSelectedBowler(null)}
        fallOfWickets={selectedBowler?.fallOfWickets}
        advancedSettings={match.advancedSettings}
        onRenamePlayer={handleRenamePlayer}
        matchContext={`${match.teamA} vs ${match.teamB}`}
      />

      {toastMessage && (
        <Entrance className="fixed bottom-6 right-6 z-50 bg-emerald-600 text-white font-bold text-xs py-2.5 px-4 rounded-xl shadow-2xl flex items-center gap-2">
          <span>{toastMessage}</span>
        </Entrance>
      )}
    </div>
  );
}
