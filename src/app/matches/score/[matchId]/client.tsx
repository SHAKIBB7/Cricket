'use client';

import { bowlerNamesById } from '@/domain/cricket/analytics/bowlerMatchup';
import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useShellRouteParam } from '@/lib/useShellRouteParam';
import Link from 'next/link';
import {
  RotateCcw,
  ArrowRightLeft,
  UserX,
  Award,
  AlertTriangle,
  Palette,
  Flag,
  FileText,
  X,
  Info,
  History,
  BarChart2,
  Shield,
  CloudRain,
  Keyboard,
  ChevronDown,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import { EventSourcedMatchEngine } from '@/domain/cricket/match-engine/EventSourcedMatchEngine';
import { DlsEngine } from '@/domain/cricket/dls/DlsEngine';
import { MatchRepository } from '@/infrastructure/storage/MatchRepository';
import type { MatchScorecard, DismissalType, Player, Bowler, BallInput, Partnership, FallOfWicket, DomainEvent } from '@/domain/cricket/types';
import type { OutConfirmPayload } from '@/components/modals/OutModal';
import type { IneligiblePlayerInfo, BowlerFigureInfo } from '@/components/modals/PlayerSelectionModal';
import type { SavedTeam } from '@/infrastructure/database/dexie-db';
import { FeatureHubRepository } from '@/infrastructure/storage/FeatureHubRepository';
import { TeamBadgeIcon } from '@/components/common/TeamBadgeIcon';
import { CompactDropdown } from '@/components/common/CompactDropdown';
import { SCOREBOARD_THEMES, ScoreboardTheme } from '@/lib/theme/scoreboard-themes';
import {
  strikeRate,
  currentRunRate,
  requiredRunRate,
  cleanPlayerName,
  playerNameKey,
} from '@/domain/cricket/formatters';
import { isRetiredHurt } from '@/domain/cricket/battingCard';
import { DotBallAnalytics } from '@/domain/cricket/analytics/DotBallAnalytics';
import { HapticFeedbackService } from '@/infrastructure/haptics/HapticFeedbackService';
import { NumericInput } from '@/components/common/NumericInput';
import { useScoringView } from '@/context/ScoringViewContext';
import { mapScoringKey, shouldHandleScoringKey } from '@/features/scoring/keyboardScoring';
import { useAuth } from '@/context/AuthContext';
import { buildLiveSnapshot } from '@/domain/live/buildLiveSnapshot';
import type { LivePointsTableRow } from '@/domain/live/types';
import { TournamentEngine } from '@/domain/tournament/TournamentEngine';
import type { LivePublishHealth } from '@/infrastructure/live/LivePublishService';
import { loadLivePublishService } from '@/infrastructure/live/loadLivePublishService';
import { getLiveBroadcastFlag, setLiveBroadcastFlag } from '@/infrastructure/live/liveBroadcastFlag';
import { getWagonWheelEnabled, setWagonWheelEnabled } from '@/infrastructure/live/wagonWheelFlag';
import { MatchSharingService } from '@/infrastructure/storage/MatchSharingService';
import {
  canScoreMatch,
  holdsScoringClaim,
  isSharedWithUser,
} from '@/domain/cricket/matchSharing';
import {
  ScoringClaimBanner,
  sharingReasonKey,
} from '@/components/scoring/MatchScorersPanel';
import { db } from '@/infrastructure/database/dexie-db';
import { useLanguage } from '@/context/LanguageContext';
import { ActiveBatsmenTable } from '@/components/scoring/ActiveBatsmenTable';
import { ActiveBowlerTable } from '@/components/scoring/ActiveBowlerTable';
import { bowlerRetiredHurtCommentary } from '@/domain/live/commentary';
import ShotZonePicker from '@/components/scoring/ShotZonePicker';
import { useIsDesktop } from '@/hooks/useIsDesktop';
import { UnifiedModal } from '@/components/overlay/UnifiedModal';
import { resolveEditTargetIndex, isPenaltyLogEntry } from '@/lib/overLogEdit';
import { normalizeSquadPlayers, teamPlayerNames, type TeamPlayer } from '@/domain/teams/playerIdentity';
import { useLongPress } from '@/hooks/useLongPress';
import { useRecentBallsAutoSlide } from '@/hooks/useRecentBallsAutoSlide';
import { motion, AnimatePresence } from 'framer-motion';
import { MotionNumber } from '@/components/common/MotionNumber';
import { WicketFlashNumber } from '@/components/scoring/WicketFlashNumber';
import { ScorePageSkeleton } from '@/components/common/Skeleton';
import { useLoadReveal } from '@/hooks/useLoadReveal';
import { RevealGroup, RevealItem } from '@/components/motion/Reveal';
import { RevealImg } from '@/components/motion/MediaReveal';
import { preloadImages } from '@/lib/preload-images';
import { ToastNotification } from '@/components/common/ToastNotification';
import { showAppToast } from '@/components/common/AppToast';
import { usePdfDownload } from '@/features/scoring/pdf/usePdfDownload';
import { PdfLoadingOverlay } from '@/components/common/PdfLoadingOverlay';

const BatsmanProfileModal = dynamic(
  () => import('@/components/modals/BatsmanProfileModal').then((mod) => mod.BatsmanProfileModal || mod.default),
  { ssr: false }
);
const BowlerProfileModal = dynamic(
  () => import('@/components/modals/BowlerProfileModal').then((mod) => mod.BowlerProfileModal || mod.default),
  { ssr: false }
);
const MatchesPanel = dynamic(
  () => import('@/components/scoring/MatchesPanel').then((mod) => mod.MatchesPanel),
  { ssr: false }
);
const AdvancedAnalyticsPanel = dynamic(
  () => import('@/components/scoring/AdvancedAnalyticsPanel').then((mod) => mod.AdvancedAnalyticsPanel),
  { ssr: false }
);
const IntegratedScoreboard = dynamic(
  () => import('@/components/scoring/IntegratedScoreboard').then((mod) => mod.IntegratedScoreboard),
  { ssr: false }
);
const HistoricalBallEditModal = dynamic(
  () => import('@/components/modals/HistoricalBallEditModal').then((mod) => mod.HistoricalBallEditModal),
  { ssr: false }
);
const DlsModal = dynamic(
  () => import('@/components/modals/DlsModal').then((mod) => mod.DlsModal),
  { ssr: false }
);
const OutModal = dynamic(
  () => import('@/components/modals/OutModal').then((mod) => mod.OutModal),
  { ssr: false }
);
// Phase 5.2b: the Scorers panel renders only inside the Match
// Info modal — dynamic-import it (with the MatchSharingService
// chain) instead of carrying it in the score route's initial
// bundle. The claim banner stays static: it is a first-paint
// element for shared scorers.
const MatchScorersPanel = dynamic(
  () => import('@/components/scoring/MatchScorersPanelBody').then((mod) => mod.MatchScorersPanel),
  { ssr: false }
);
const PlayerSelectionModal = dynamic(
  () => import('@/components/modals/PlayerSelectionModal').then((mod) => mod.PlayerSelectionModal),
  { ssr: false }
);

import { TargetProgressBar } from '@/components/scoring/TargetProgressBar';
import { MatchProgressBar } from '@/components/scoring/MatchProgressBar';
import { triggerKeypadCelebration, clearKeypadCelebration } from '@/components/scoring/keypadCelebration';
import { BROADCAST_GREEN, BRAND_HEX } from '@/lib/theme/palette-constants';

interface OverBallButtonProps {
  ball: string;
  idx: number;
  onEdit: (idx: number) => void;
  isDesktop?: boolean;
}

// Wave P (audit #21): memoized — the over strip re-rendered every
// ball on every render of the page; with a stable onEdit (see
// handleOpenEditBallStable) an unchanged ball now skips entirely.
const OverBallButton = React.memo(React.forwardRef<HTMLButtonElement, OverBallButtonProps>(
  function OverBallButton(
    { ball, idx, onEdit, isDesktop = false }: OverBallButtonProps,
    ref
  ) {
    const { handlers, isPressing } = useLongPress(() => onEdit(idx), {
      threshold: 500,
      moveThreshold: 10,
      hapticFeedback: true,
      hapticPattern: 50,
    });

    const isWkt = ball === 'W' || ball.includes('Out') || ball.includes('+W');
    const isSix = ball === '6' || ball.endsWith('6');
    const isFour = ball === '4' || ball.endsWith('4');
    const isExtra = ball.startsWith('Wd') || ball.startsWith('Nb');
    const isDot = ball === '0';
    const isMultiChar = ball.length > 1;

    const colorClasses = isWkt
      ? 'bg-red-600 text-white border-red-500 shadow-red-600/20'
      : isSix
      ? 'bg-purple-600 text-white border-purple-500 shadow-purple-600/20'
      : isFour
      ? 'bg-blue-600 text-white border-blue-500 shadow-blue-600/20'
      : isExtra
      ? 'bg-amber-500 text-slate-950 border-amber-400 shadow-amber-500/20'
      : isDot
      ? 'bg-[var(--muted)] text-[var(--foreground)] border-[var(--border)]'
      : 'bg-emerald-600 text-white border-emerald-500 shadow-emerald-600/20';

    // TAIMUR spec (2026-12-06): on MOBILE the VISUAL disc is
    // 24px (h-[24px] / w-[24px] / min-w-[24px]) with a 12px
    // label — the Wave U2 44px disc dwarfed its label. Mirrors
    // the shared components/scoring/OverBallButton sizing. The
    // effective touch / long-press target stays ≥44px via the
    // ::before hit-area expansion in the className below
    // (before:min-w-[44px] / before:min-h-[44px]). Desktop
    // keeps the full 44px discs (h-11 / w-11 / min-w-11).
    const sizeClasses = isDesktop
      ? `h-11 ${
          isMultiChar
            ? 'min-w-11 px-2.5 text-xs'
            : 'w-11 aspect-square text-sm'
        }`
      : `h-[24px] ${
          isMultiChar
            ? 'min-w-[24px] px-2 text-[12px]'
            : 'w-[24px] aspect-square text-[12px]'
        }`;

    const titleText = isDesktop
      ? `Delivery ${idx + 1}: ${ball} (Long press to edit)`
      : `Ball ${idx + 1}: ${ball} (Long press to edit)`;

    const ariaLabel = `${isDesktop ? 'Delivery' : 'Ball'} ${idx + 1}: ${ball}. Long press for 1 second to edit.`;

    // Dead-click fix (2026-12-19): penalty markers (+5P / -5P) are
    // not deliveries — ported from the shared OverBallButton: a
    // plain non-interactive dashed chip, no long-press edit that
    // silently no-ops.
    if (isPenaltyLogEntry(ball)) {
      return (
        <motion.div
          layout="position"
          data-testid={isDesktop ? `desktop-over-penalty-${idx}` : `over-penalty-${idx}`}
          initial={{ opacity: 0, scale: 0.7 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.7 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
          title={`Penalty runs: ${ball}`}
          aria-label={`Penalty runs ${ball}. Not a delivery.`}
          className={`${sizeClasses} rounded-full flex items-center justify-center font-black shrink-0 leading-none text-center select-none border border-dashed border-amber-500/70 text-amber-600 dark:text-amber-400 bg-amber-500/10`}
        >
          {ball}
        </motion.div>
      );
    }

    return (
      <motion.button
        ref={ref}
        data-testid={isDesktop ? `desktop-over-ball-${idx}` : `over-ball-${idx}`}
        initial={{ opacity: 0, scale: 0.7, x: isDesktop ? 15 : 12 }}
        animate={{
          opacity: 1,
          scale: isPressing ? 0.92 : 1,
          x: 0,
        }}
        exit={{ opacity: 0, scale: 0.7, x: isDesktop ? -15 : -12 }}
        transition={{ duration: isPressing ? 0.15 : 0.18, ease: 'easeOut' }}
        whileHover={{ scale: 1.05 }}
        whileTap={{ scale: 0.95 }}
        type="button"
        {...handlers}
        title={titleText}
        aria-label={ariaLabel}
        style={{
          WebkitTouchCallout: 'none',
          userSelect: 'none',
          touchAction: 'pan-x',
        }}
        className={`${sizeClasses} rounded-full flex items-center justify-center font-black shrink-0 leading-none text-center cursor-pointer shadow-xs select-none border relative before:content-[''] before:absolute before:-inset-1.5 before:min-w-[44px] before:min-h-[44px] before:pointer-events-auto ${colorClasses} ${
          isPressing ? 'brightness-110 shadow-md' : ''
        }`}
      >
        {ball === '0' ? '0' : ball}
      </motion.button>
    );
  }
));

/**
 * Phase 1 (Player ID): resolve the stable id for a player the scorer
 * picked BY NAME in a modal, from the identity sources the client
 * actually holds — the innings records (Player/Bowler.playerId) and
 * the squad entries (TeamPlayer.id). The id is returned ONLY when
 * every matching source agrees on exactly one distinct id. A
 * duplicate name carrying different ids is genuinely ambiguous from
 * a name-only pick, so it resolves to undefined and the engine keeps
 * its legacy name lookup — a guessed identity is never stamped.
 */
function resolvePickedPlayerId(
  pickedName: string,
  records: Array<{ name: string; playerId?: string }>,
  squadPlayers: TeamPlayer[]
): string | undefined {
  const key = playerNameKey(pickedName);
  if (!key) return undefined;
  const ids = new Set<string>();
  for (const r of records) {
    if (r.playerId && playerNameKey(r.name) === key) ids.add(r.playerId);
  }
  for (const p of squadPlayers) {
    if (p.id && playerNameKey(p.name) === key) ids.add(p.id);
  }
  return ids.size === 1 ? Array.from(ids)[0] : undefined;
}

/**
 * Squad NAMES for one team, from the same sources the mid-innings
 * pickers use: a saved team's player list wins; otherwise the
 * match's own recorded squad (advancedSettings.teamASquad /
 * teamBSquad). Extracted from the battingSquad / bowlingSquad memos
 * so the innings-transition picker can derive the SECOND innings'
 * squads (batting = the first innings' bowling team, fielding =
 * its batting team) with identical behaviour.
 */
function squadNamesForTeam(
  engine: EventSourcedMatchEngine | null,
  savedTeams: SavedTeam[],
  teamName: string | undefined
): string[] {
  if (!engine || !teamName) return [];
  const found = savedTeams.find(
    (t) => t.name.trim().toLowerCase() === teamName.trim().toLowerCase()
  );
  if (found && Array.isArray(found.players) && found.players.length > 0) {
    // F9-β2: saved squads are TeamPlayer[] — project to names until
    // β3 threads ids into matches.
    return teamPlayerNames(found.players);
  }
  if (teamName === engine.teamA && engine.advancedSettings?.teamASquad) {
    return teamPlayerNames(engine.advancedSettings.teamASquad);
  }
  if (teamName === engine.teamB && engine.advancedSettings?.teamBSquad) {
    return teamPlayerNames(engine.advancedSettings.teamBSquad);
  }
  return [];
}

/**
 * Bug Hunt 7 (2026-12-08): the ENTRIES behind squadNamesForTeam —
 * same source selection, but keeping the stable ids so the
 * innings-transition flow can stamp the chase openers' and
 * opening bowler's playerIds (the name-only projection left them
 * undefined for saved-team squads, the common case, so innings 2
 * started identity-less and careers fell back to name keys).
 */
function squadPlayersForTeam(
  engine: EventSourcedMatchEngine | null,
  savedTeams: SavedTeam[],
  teamName: string | undefined
): TeamPlayer[] {
  if (!engine || !teamName) return [];
  const found = savedTeams.find(
    (t) => t.name.trim().toLowerCase() === teamName.trim().toLowerCase()
  );
  if (found && Array.isArray(found.players) && found.players.length > 0) {
    return normalizeSquadPlayers(found.players);
  }
  if (teamName === engine.teamA && engine.advancedSettings?.teamASquad) {
    return normalizeSquadPlayers(engine.advancedSettings.teamASquad);
  }
  if (teamName === engine.teamB && engine.advancedSettings?.teamBSquad) {
    return normalizeSquadPlayers(engine.advancedSettings.teamBSquad);
  }
  return [];
}

/** First occurrence wins; identity is the canonical name key. */
function dedupeSquadNames(names: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const n of names) {
    const k = playerNameKey(n);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(n);
  }
  return out;
}

export default function LiveScoringPage() {
  preloadImages('/assets/illustrations/chase_batsman.png');
  const router = useRouter();
  // Capacitor shell: recovers the real id when the export's
  // placeholder param ('_') is frozen into the shell (no-op on web).
  const matchId = useShellRouteParam('matchId', 2);

  const [engine, setEngine] = useState<EventSourcedMatchEngine | null>(null);
  const { activeView, toggleView, closeView } = useScoringView();
  // Bug 14: mount only the scorer tree for the current viewport (see hook).
  const isDesktop = useIsDesktop();
  const { language, t } = useLanguage();
  const [selectedTheme, setSelectedTheme] = useState<ScoreboardTheme>(SCOREBOARD_THEMES[0]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  // Motion system (2026-11-11): the restore skeleton shows only
  // when engine restore runs past the grace window (a fast local
  // restore renders plainly); the restored scoreboard then
  // reveals as ONE block — never per-row, this is live data.
  const { showSkeleton, reveal } = useLoadReveal(loading);

  // Auto-slide scroll containers for Recent Balls Row
  const currentOverLog = engine?.currentInnings?.thisOverLog ?? [];
  const { containerRef: mobileOverScrollRef } = useRecentBallsAutoSlide(currentOverLog);
  const { containerRef: desktopOverScrollRef } = useRecentBallsAutoSlide(currentOverLog);

  // Selected modifier flag: Wide, No Ball, Byes, Leg Byes, Wicket
  type ExtraFlag = 'none' | 'wide' | 'no_ball' | 'bye' | 'leg_bye' | 'wicket';
  const [extraFlag, setExtraFlag] = useState<ExtraFlag>('none');

  // Wagon Wheel Phase 4: the optional shot-zone prompt for the ball
  // JUST scored. The ball is already saved when this appears — the
  // prompt only annotates it (engine.setBallShotZone) when the
  // scorer taps a zone; Skip, or scoring the next ball, leaves the
  // ball exactly as scored. ballIndex counts the innings'
  // BALL_SCORED events (editHistoricalBall's addressing).
  const [zonePrompt, setZonePrompt] = useState<{
    inningsNumber: number;
    ballIndex: number;
    legalBallIndex: number;
    runs: number;
    strikerName: string;
    leftHanded: boolean;
  } | null>(null);
  // Bug Hunt 7: how many BALL_SCORED events the log held when the
  // picker last armed — a scoring call that appends nothing (a
  // silently refused ball) must not re-arm for the previous ball.
  const armedBallCountRef = useRef(0);

  // Wagon Wheel capture is OPT-IN per device (TAIMUR 2026-12-06):
  // default OFF, flipped by the switch in the Match Info modal and
  // persisted on this device only (wagonWheelFlag). The ref mirror
  // serves armZonePrompt, which runs inside scoring handlers.
  const [wagonEnabled, setWagonEnabled] = useState(false);
  const wagonEnabledRef = useRef(false);
  useEffect(() => {
    const on = getWagonWheelEnabled();
    wagonEnabledRef.current = on;
    setWagonEnabled(on);
  }, []);

  // Modals
  const [showWicketModal, setShowWicketModal] = useState(false);
  const [showRetireModal, setShowRetireModal] = useState(false);
  // Bowler long-press menu (2026-12-21): Change (no ball yet) /
  // Retired Hurt (mid-over). Mode rides into handleChangeBowler.
  const [showBowlerMenu, setShowBowlerMenu] = useState(false);
  const [bowlerChangeMode, setBowlerChangeMode] = useState<'change' | 'retired-hurt' | null>(null);
  const [showPenaltyModal, setShowPenaltyModal] = useState(false);
  const [showInningsTransitionModal, setShowInningsTransitionModal] = useState(false);
  const [showMatchInfoModal, setShowMatchInfoModal] = useState(false);
  const [showDlsModal, setShowDlsModal] = useState(false);
  const [pendingRunForWicket, setPendingRunForWicket] = useState(0);

  // Detail Profile Modals
  const [selectedBatsman, setSelectedBatsman] = useState<{
    player: Player;
    isStriker?: boolean;
    isNonStriker?: boolean;
    battingPosition?: number;
    partnerships?: Partnership[];
    fallOfWickets?: FallOfWicket[];
  } | null>(null);
  const [selectedBowler, setSelectedBowler] = useState<{
    bowler: Bowler;
    isCurrentlyBowling?: boolean;
    ongoingOverLog?: string[];
    ongoingMatchOver?: number;
    fallOfWickets?: FallOfWicket[];
  } | Bowler | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Auto-dismiss toast notification after 3.5s
  useEffect(() => {
    if (!toastMessage) return;
    const timer = setTimeout(() => {
      setToastMessage(null);
    }, 3500);
    return () => clearTimeout(timer);
  }, [toastMessage]);

  // Wicket Form State
  const [dismissalType, setDismissalType] = useState<DismissalType>('Bowled');

  // Saved Teams & Squad Management State
  const [savedTeams, setSavedTeams] = useState<SavedTeam[]>([]);

  // Squad Player Selection Modal State
  const [showPlayerSelectModal, setShowPlayerSelectModal] = useState(false);
  const [playerSelectType, setPlayerSelectType] = useState<'batter' | 'bowler'>('batter');
  const [playerSelectTitle, setPlayerSelectTitle] = useState(() => t('score_select_player', 'Select Player'));
  const [batterSlotTarget, setBatterSlotTarget] = useState<'striker' | 'nonStriker' | 'incoming'>('striker');

  // Wave P (audit #21): these two are useCallbacks (deps: the
  // language-stable `t` + state setters) because the memoized
  // ActiveBatsmenTable / ActiveBowlerTable receive them — a fresh
  // function identity per render defeated their React.memo on
  // every ball.
  const openBatterSelector = useCallback((slot: 'striker' | 'nonStriker' | 'incoming') => {
    setBatterSlotTarget(slot);
    setPlayerSelectType('batter');
    setPlayerSelectTitle(
      slot === 'striker'
        ? t('score_select_striker', 'Select Striker')
        : slot === 'nonStriker'
        ? t('score_select_non_striker', 'Select Non-Striker')
        : t('score_select_next_batter', 'Select Next Batter')
    );
    setShowPlayerSelectModal(true);
  }, [t]);

  const openBowlerSelector = useCallback(() => {
    setPlayerSelectType('bowler');
    setPlayerSelectTitle(t('select_bowler', 'Select Bowler'));
    setShowPlayerSelectModal(true);
  }, [t]);

  const handleLongPressBowler = useCallback(() => {
    setShowBowlerMenu(true);
  }, []);

  /** Stable boolean adapter for ActiveBatsmenTable's
   * onOpenBatterSelector (the table speaks booleans, the modal
   * speaks slots). */
  const handleOpenBatterSelector = useCallback((isStriker: boolean) => {
    openBatterSelector(isStriker ? 'striker' : 'nonStriker');
  }, [openBatterSelector]);

  /** Wave P (#21): the scoreboard view's close action, extracted
   * from an inline prop on the memoized IntegratedScoreboard. */
  const handleCloseScoreboard = useCallback(() => {
    setSelectedBatsman(null);
    setSelectedBowler(null);
    closeView();
  }, [closeView]);

  /** Scoreboard hero click (TAIMUR, 2026-12-19): tapping the main
   * scoreboard banner opens the full batsmen list (the
   * IntegratedScoreboard view, same as the header SCOREBOARD
   * button). The hero had no handler at all, so the tap did
   * nothing. Inner controls (palette/theme picker, keyboard
   * legend) keep their own job — clicks starting on them are
   * exempt. */
  const handleOpenScoreboard = useCallback(
    (e: React.MouseEvent) => {
      if (
        (e.target as HTMLElement).closest(
          'button, a, input, select, [role="option"], [role="combobox"]'
        )
      ) {
        return;
      }
      toggleView('scoreboard');
    },
    [toggleView]
  );

  // Wave P (#21): stable delegates for handlers that are defined
  // AFTER the loading early-return (handleOpenEditBall,
  // handleZonePick, handleZoneSkip) and so cannot be
  // useCallbacks themselves — the same ref-mirror pattern as
  // handlersRef below. The impls are re-assigned on every render
  // next to their definitions; these wrappers never change
  // identity, so memoized children (OverBallButton,
  // ShotZonePicker) can actually skip re-renders.
  const openEditBallImplRef = useRef<(idx: number) => void>(() => {});
  const handleOpenEditBallStable = useCallback((idx: number) => {
    openEditBallImplRef.current(idx);
  }, []);
  const zonePickImplRef = useRef<(zone: number) => void>(() => {});
  const zoneSkipImplRef = useRef<() => void>(() => {});
  const handleZonePickStable = useCallback((zone: number) => {
    zonePickImplRef.current(zone);
  }, []);
  const handleZoneSkipStable = useCallback(() => {
    zoneSkipImplRef.current();
  }, []);

  const [bowlerError, setBowlerError] = useState<string | null>(null);

  const openBowlerModal = () => {
    setBowlerError(null);
    openBowlerSelector();
  };

  // Penalty Form State
  const [penaltyRuns, setPenaltyRuns] = useState<number | string>(5);
  const [awardedToBatting, setAwardedToBatting] = useState(true);
  const [penaltyReason, setPenaltyReason] = useState('Ball tampering / fielding violation');

  // 2nd Innings Transition Form State
  const [inn2Striker, setInn2Striker] = useState('');
  const [inn2NonStriker, setInn2NonStriker] = useState('');
  const [inn2Bowler, setInn2Bowler] = useState('');
  // Audit 2026-11-10: the chase openers' batting hands — the engine
  // has accepted them since the hand fix, but this form never
  // collected them, so every chase opener was recorded Right-hand.
  const [inn2StrikerHand, setInn2StrikerHand] = useState<'Right-hand Batsman' | 'Left-hand Batsman'>('Right-hand Batsman');
  const [inn2NonStrikerHand, setInn2NonStrikerHand] = useState<'Right-hand Batsman' | 'Left-hand Batsman'>('Right-hand Batsman');
  // Which transition field the unified squad picker is currently
  // serving (null = the picker is in its mid-innings role). The
  // three chase-setup fields pick from the team squads through the
  // same PlayerSelectionModal as the mid-innings slots.
  const [inn2PickTarget, setInn2PickTarget] = useState<'striker' | 'nonStriker' | 'bowler' | null>(null);

  // Historical Ball Edit State
  const [editingBallInfo, setEditingBallInfo] = useState<{
    ballEvent: any;
    ballIndex: number;
    inningsNumber: number;
  } | null>(null);

  const {
    isGenerating: isExportingPdf,
    downloadPdf,
  } = usePdfDownload();

  const handleDownloadPdf = async () => {
    if (!engine) return;
    await downloadPdf(engine.toScorecard());
  };

  // ——— Live Spectating broadcast (2026-11-25) ———
  // When the scorer turns broadcasting on, every persisted state is
  // also published as a public snapshot (Firestore live_matches) so
  // anyone with the app can watch ball-by-ball. Publishing is
  // fire-and-forget and can never break scoring (LivePublishService).
  const { user } = useAuth();
  // ——— Multi-scorer sharing (Phase 3.1b) ———
  // The sharing view of the loaded record (owner uid, scorer
  // list, claim). Seeded from the scorecard at load and replaced
  // wholesale by every MatchSharingService result, so the
  // Scorers panel, the claim gate and the live publish-as-uid
  // all read one source. The ref mirror serves the callbacks
  // (publish / Go Live) that must not re-subscribe per render.
  const [sharingMatch, setSharingMatch] = useState<MatchScorecard | null>(null);
  const sharingMatchRef = useRef<MatchScorecard | null>(null);
  const myUid = user?.uid ?? null;
  const sharedWithMe = sharingMatch ? isSharedWithUser(sharingMatch, myUid) : false;
  // A listed scorer who does not hold the claim is read-only:
  // the keypad/modifiers disable (the same `disabled` mechanism
  // the over-complete state uses) and the handlers refuse.
  // Owner and anonymous/local usage are never locked.
  const scoringLocked =
    !!sharingMatch && sharedWithMe && !canScoreMatch(sharingMatch, myUid);
  const scoringLockedRef = useRef(false);
  scoringLockedRef.current = scoringLocked;
  const [liveOn, setLiveOn] = useState(false);
  const liveOnRef = useRef(false);
  const liveUidRef = useRef<string | null>(null);
  const liveTournamentNameRef = useRef<string | null>(null);
  const liveSessionPublishedRef = useRef<string | null>(null);
  // Live Pro (schema v2): the points table the viewer page's Info
  // tab renders. Computed off the scoring path and cached in a ref;
  // maybePublishLive stays synchronous and reads whatever is here.
  // Live Pro bug hunt M3: the cache is tagged with the match it was
  // computed for — a table must never ride on another match's
  // snapshot after a match switch.
  const livePointsTableRef = useRef<{ matchId: string; rows: LivePointsTableRow[] } | null>(null);
  const livePointsTableTournamentRef = useRef<string | null>(null);
  const livePointsTableAttemptRef = useRef(0);
  // The match currently loaded on this page; async completions
  // check it before storing anything match-scoped (M3).
  const liveMatchIdRef = useRef<string | null>(null);

  // Recompute the tournament standings for the live snapshot.
  // Freshness (Live Pro bug hunt L7): keyed by tournament only —
  // the cached table is recomputed at most once per 60s (the
  // attempt throttle), however the completed-match count moves
  // underneath it. Every failure path leaves the table alone and
  // is swallowed — standings are decorative for the broadcast and
  // must never break or delay publishing or scoring.
  const refreshLivePointsTable = useCallback(async (sc: MatchScorecard): Promise<void> => {
    const forMatchId = sc.id;
    const tournamentId = sc.advancedSettings?.tournamentId;
    if (!tournamentId) {
      if (livePointsTableRef.current?.matchId === forMatchId) livePointsTableRef.current = null;
      livePointsTableTournamentRef.current = null;
      return;
    }
    if (
      livePointsTableTournamentRef.current === tournamentId &&
      Date.now() - livePointsTableAttemptRef.current < 60_000
    ) {
      return; // cache still fresh for this tournament
    }
    livePointsTableAttemptRef.current = Date.now();
    try {
      const [tournament, matches] = await Promise.all([
        FeatureHubRepository.getTournament(tournamentId),
        MatchRepository.getAllMatches(),
      ]);
      // M3: the page may have moved to a different match while the
      // archive was being read — never store a table computed for
      // a match that is no longer the one on screen.
      if (liveMatchIdRef.current !== forMatchId) return;
      if (!tournament) {
        livePointsTableRef.current = null;
        livePointsTableTournamentRef.current = null;
        return;
      }
      const rows = TournamentEngine.standings(tournament, matches).map((row) => ({
        team: row.team,
        played: row.played,
        won: row.wins,
        lost: row.losses,
        tied: row.ties,
        points: row.points,
        nrr: Math.round((row.netRunRate ?? 0) * 1000) / 1000,
      }));
      livePointsTableRef.current = rows.length > 0 ? { matchId: forMatchId, rows } : null;
      livePointsTableTournamentRef.current = tournamentId;
    } catch {
      // Leave whatever the ref already holds (null on first run).
    }
  }, []);

  useEffect(() => {
    liveUidRef.current = user?.uid ?? null;
  }, [user]);

  // Phase 3.1a (multi-scorer): stamp the acting user's uid onto
  // new ball events (DomainEvent.actorId) so a shared match's
  // log shows who scored what. Plumbing only — no visual or
  // behavioural change; a signed-out scorer stamps nothing.
  useEffect(() => {
    engine?.setActorId(user?.uid ?? null);
  }, [engine, user]);

  // Restore this user's per-match broadcast choice (D-M3: scoped
  // by uid, so it resolves once the signed-in user is known and
  // never inherits another account's choice on a shared device).
  useEffect(() => {
    if (!matchId) return;
    const on = getLiveBroadcastFlag(matchId, user?.uid);
    liveOnRef.current = on;
    setLiveOn(on);
  }, [matchId, user?.uid]);

  const maybePublishLive = useCallback((sc: MatchScorecard, evts: DomainEvent[]): void => {
    const signedInUid = liveUidRef.current;
    if (!liveOnRef.current || !signedInUid) return;
    // Multi-scorer (3.1b): the live_matches document belongs to
    // the match OWNER — a claim-holding scorer publishes under
    // the owner's uid (sc.userId / the sharing view), which is
    // the uid the Firestore live rule checks.
    const sharedView = sharingMatchRef.current;
    const uid =
      sharedView && isSharedWithUser(sharedView, signedInUid)
        ? sharedView.userId
        : signedInUid;
    if (!uid) return;
    // Standings refresh: fire-and-forget on every publish;
    // refreshLivePointsTable self-throttles to one recompute per
    // 60s (L7), and the publish below reads the cached ref and
    // never waits for it.
    void refreshLivePointsTable(sc);
    try {
      const snapshot = buildLiveSnapshot(sc, evts, {
        tournamentName: liveTournamentNameRef.current,
        // M3: only this match's own table may ride on its
        // snapshot — a cached table tagged with a different
        // match id is dropped, never leaked into this publish.
        pointsTable:
          livePointsTableRef.current?.matchId === sc.id ? livePointsTableRef.current.rows : null,
      });
      // Wave P (audit #23): the publish service (and with it the
      // Firestore SDK chunk) loads on first need — Go Live armed
      // or the first publish attempt. The loader caches one module
      // promise, so queued publishes attach in call order and the
      // service's own throttle/latest-snapshot semantics are
      // unchanged once it lands. A failed chunk load is logged
      // like a failed publish and retried by the next call (the
      // loader clears its cache on rejection).
      void loadLivePublishService()
        .then((svc) => {
          svc.publishLiveMatch(uid, snapshot);
        })
        .catch((err) => {
          console.error('Live publish failed:', err);
        });
    } catch (err) {
      console.error('Live publish failed:', err);
    }
  }, [refreshLivePointsTable]);

  // Publish once when a broadcast session becomes ready (page reopened
  // or sign-in completed mid-match) so viewers are not stuck on a
  // stale state until the next ball.
  useEffect(() => {
    if (!liveOn || !user || !engine || !matchId) return;
    const key = `${matchId}:${user.uid}`;
    if (liveSessionPublishedRef.current === key) return;
    liveSessionPublishedRef.current = key;
    maybePublishLive(engine.toScorecard(), engine.events);
  }, [liveOn, user, engine, matchId, maybePublishLive]);

  // Scorer heartbeat (live expiry, 2026-12-20): while Go Live is
  // on and this page is open, re-publish every 5 min even with no
  // ball, so viewers' 45-min hard-off genuinely means the
  // scorer is gone — a present scorer in a rain delay never ages
  // out. The publish service turns a no-change call into at most
  // one tiny updatedAtMs write per 10 min. Stops on Go Live off /
  // unmount (effect cleanup) and on completion (a completed
  // publish would cancel the doc's +30 min self-delete).
  useEffect(() => {
    if (!liveOn || !user || !engine || !matchId) return;
    const id = setInterval(() => {
      const sc = engine.toScorecard();
      if (sc.status === 'COMPLETED' || sc.status === 'ABANDONED') {
        clearInterval(id);
        return;
      }
      maybePublishLive(sc, engine.events);
    }, 5 * 60 * 1000);
    return () => clearInterval(id);
  }, [liveOn, user, engine, matchId, maybePublishLive]);

  // Publish health (Phase 1, 2026-12-01): publishing errors are
  // swallowed inside LivePublishService by design, so the recorded
  // health is the ONLY way the scorer can see a dead broadcast —
  // it drives the Match Info status line and the on-screen warning
  // bar below. Read-only: the Go Live switch stays in the modal.
  const [liveHealth, setLiveHealth] = useState<LivePublishHealth | null>(null);
  useEffect(() => {
    // Wave P (audit #23): the subscription lives behind the lazy
    // loader and is only opened while broadcasting — health is
    // rendered exclusively under `liveOn` (the warning strip and
    // the Match Info status lines), and no health record can exist
    // before the first publish, which itself loads the service.
    if (!matchId || !liveOn) return;
    let unsubscribe: (() => void) | undefined;
    let cancelled = false;
    void loadLivePublishService()
      .then((svc) => {
        if (!cancelled) unsubscribe = svc.subscribeLivePublishHealth(matchId, setLiveHealth);
      })
      .catch(() => {
        // Chunk unavailable (offline first visit): no health to
        // show; the next publish attempt retries the load.
      });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [matchId, liveOn]);

  const handleToggleLive = useCallback((): void => {
    if (!matchId) return;
    if (liveOnRef.current) {
      liveOnRef.current = false;
      setLiveOn(false);
      setLiveBroadcastFlag(matchId, false, liveUidRef.current);
      // Wave P (#23): unpublish through the lazy loader (the
      // service is already loaded if this session published; the
      // load also covers a page reload where the flag was on but
      // nothing has published yet). The health record the old
      // subscription would have cleared to null is mirrored here.
      void loadLivePublishService()
        .then((svc) => svc.unpublishLiveMatch(matchId))
        .catch(() => {
          // Chunk unavailable: the service queues failed deletes
          // persistently once loaded; the staleness age-out is the
          // backstop, exactly as before this split.
        });
      setLiveHealth(null);
      showAppToast(language === 'bn' ? 'লাইভ সম্প্রচার বন্ধ হয়েছে' : 'Live broadcast stopped');
      return;
    }
    if (!liveUidRef.current) {
      showAppToast(
        language === 'bn'
          ? 'লাইভ সম্প্রচার করতে প্রোফাইল থেকে সাইন ইন করুন'
          : 'Sign in from Profile to broadcast this match live',
      );
      return;
    }
    // Multi-scorer (3.1b): on a shared match only the claim
    // holder may broadcast — the live rule denies anyone else,
    // so refuse here instead of lighting a dead ON AIR switch.
    const sharedView = sharingMatchRef.current;
    if (
      sharedView &&
      isSharedWithUser(sharedView, liveUidRef.current) &&
      !holdsScoringClaim(sharedView, liveUidRef.current)
    ) {
      showAppToast(
        t('share_live_claim_only', 'Only the scorer holding the claim can go live for this match'),
      );
      return;
    }
    liveOnRef.current = true;
    setLiveOn(true);
    setLiveBroadcastFlag(matchId, true, liveUidRef.current);
    liveSessionPublishedRef.current = null;
    if (engine) maybePublishLive(engine.toScorecard(), engine.events);
    showAppToast(
      language === 'bn'
        ? 'আপনি এখন লাইভে! যে কেউ অ্যাপ থেকে ম্যাচটি দেখতে পারবে'
        : 'You are LIVE — anyone with the app can watch this match',
    );
  }, [matchId, engine, language, maybePublishLive, t]);

  // Persist State to Dexie IndexedDB with Serialized Queue & Delta Event Appends
  const lastSavedEventIndexRef = useRef(0);
  const isPersistingRef = useRef(false);
  const pendingPersistEngineRef = useRef<EventSourcedMatchEngine | null>(null);
  // Cross-tab guard (Ultimate audit F2): two tabs scoring the same
  // match share one IndexedDB; without a signal, the stale tab's next
  // persist silently overwrites the fresh tab's balls (verified in
  // Stage B simulation: a scored single vanished). Tabs announce
  // persists over a BroadcastChannel; a tab that hears one warns
  // instead of silently clobbering.
  const matchChannelRef = useRef<BroadcastChannel | null>(null);
  const [crossTabWarning, setCrossTabWarning] = useState(false);
  // Wave U2 (#19): keyboard-shortcuts legend (desktop header).
  const [showKbdLegend, setShowKbdLegend] = useState(false);
  // Wave U2 (#19): "a dialog owns the keyboard" mirror for the
  // mount-once keydown listener — true while any modal/dialog is
  // open, while a player profile/selection is up, while a ball is
  // being edited, or while a page-replacing view (matches /
  // analytics / scoreboard) has replaced the scoring tree.
  const padBlockedRef = useRef(false);
  padBlockedRef.current =
    showWicketModal ||
    showRetireModal ||
    showPenaltyModal ||
    showInningsTransitionModal ||
    showMatchInfoModal ||
    showDlsModal ||
    showPlayerSelectModal ||
    selectedBatsman !== null ||
    selectedBowler !== null ||
    editingBallInfo !== null ||
    crossTabWarning ||
    activeView !== null;

  const persistState = useCallback(async (eng: EventSourcedMatchEngine): Promise<void> => {
    pendingPersistEngineRef.current = eng;
    if (isPersistingRef.current) return;
    isPersistingRef.current = true;
    try {
      let lastSc: MatchScorecard | null = null;
      let lastEvents: DomainEvent[] | null = null;
      while (pendingPersistEngineRef.current) {
        const target = pendingPersistEngineRef.current;
        pendingPersistEngineRef.current = null;
        const sc = target.toScorecard();
        const fromIdx = lastSavedEventIndexRef.current;
        await MatchRepository.saveMatchWithEvents(sc, target.events, fromIdx);
        lastSavedEventIndexRef.current = target.events.length;
        lastSc = sc;
        lastEvents = target.events;
      }
      // Live Spectating: publish the freshest saved state (no-op
      // unless broadcasting is on and the scorer is signed in).
      if (lastSc && lastEvents) maybePublishLive(lastSc, lastEvents);
      matchChannelRef.current?.postMessage({ type: 'updated' });
    } catch (err) {
      console.error('Failed to persist match state to IndexedDB:', err);
    } finally {
      isPersistingRef.current = false;
    }
  }, [maybePublishLive]);

  useEffect(() => {
    if (!matchId || typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(`csp-match-${matchId}`);
    matchChannelRef.current = channel;
    channel.onmessage = () => setCrossTabWarning(true);
    return () => {
      channel.close();
      matchChannelRef.current = null;
    };
  }, [matchId]);

  // Load Match with parallelized IndexedDB operations to eliminate render delay
  useEffect(() => {
    async function loadMatch() {
      if (!matchId) return;

      // Live Pro bug hunt M3: a new match starts with no cached
      // points table — and any standings refresh still in flight
      // for the previous match will see liveMatchIdRef has moved
      // on and refuse to store its result.
      liveMatchIdRef.current = matchId;
      livePointsTableRef.current = null;
      livePointsTableTournamentRef.current = null;
      livePointsTableAttemptRef.current = 0;

      // Bug Hunt 7 (2026-12-08): the chase-setup form belongs to
      // the match it was filled for. The page component is reused
      // across /matches/score/[matchId] param changes, and these
      // fields were never reset — the previous match's openers,
      // bowler and hand choices arrived pre-filled in the next
      // match's transition modal, one tap away from starting its
      // chase with the wrong players.
      setInn2Striker('');
      setInn2NonStriker('');
      setInn2Bowler('');
      setInn2StrikerHand('Right-hand Batsman');
      setInn2NonStrikerHand('Right-hand Batsman');
      setInn2PickTarget(null);

      // F4-04: a rejected load must end the loading state and surface
      // an error — never a perpetual skeleton with an unhandled
      // rejection.
      try {
      // Parallelize scorecard & event log retrieval to minimize IndexedDB wait time
      const [scorecard, existingEvents] = await Promise.all([
        MatchRepository.getMatch(matchId),
        MatchRepository.getEventsForMatch(matchId),
      ]);

      if (!scorecard) {
        router.push('/matches/history');
        return;
      }

      // Multi-scorer (3.1b): seed the sharing view from the
      // loaded record before first paint of the scoring trees.
      sharingMatchRef.current = scorecard;
      setSharingMatch(scorecard);

      // Reconstruct Engine from Scorecard. Bug hunt C-1: this page
      // used to hand-roll the rebuild (constructor + direct field
      // assignment), which never seeded the engine's monotonic
      // eventVersionCounter — every ball scored after a resume
      // reused versions 2, 3, 4…, and the version-sorted store
      // read then interleaved those balls into the middle of the
      // log, corrupting any replay (undo-after-refresh, ball
      // edit). fromScorecard — the centre page's path — passes
      // the stored events through the constructor, which seeds
      // the counter past every restored version, and deep-copies
      // the innings instead of aliasing the scorecard's objects.
      const eng = EventSourcedMatchEngine.fromScorecard(scorecard, existingEvents);
      lastSavedEventIndexRef.current = eng.events.length;

      // Unblock UI and render LCP element immediately
      setEngine(eng.clone());
      setLoading(false);

      // Live Spectating: resolve the tournament name once so live
      // snapshots can carry it (scorecards store only the id).
      const tournamentId = scorecard.advancedSettings?.tournamentId;
      if (tournamentId) {
        db.tournaments
          .get(tournamentId)
          .then((t) => {
            if (t?.name) liveTournamentNameRef.current = t.name;
          })
          .catch(() => {});
        // Live Pro: warm the points-table cache so the first
        // publish of the session already carries it.
        void refreshLivePointsTable(scorecard);
      }

      // Asynchronously fetch saved squads for modal dropdowns without blocking initial paint
      FeatureHubRepository.loadTeams()
        .then((teams) => setSavedTeams(teams))
        .catch((e) => console.error('Failed to load saved teams for squad selection:', e));
      } catch (err) {
        console.error('[ScorePage] Failed to load match:', err);
        setLoadError(true);
        setLoading(false);
      }
    }

    loadMatch();
  }, [matchId, router]);

  // Stable refs for keyboard listener
  const engineRef = useRef(engine);
  engineRef.current = engine;
  const handlersRef = useRef<{
    handleScoreRun?: (runs: number) => void;
    handleUndo?: () => void;
    handleSwapStrike?: () => void;
    toggleExtraFlag?: (flag: ExtraFlag) => void;
  }>({});

  // Keyboard Shortcuts Hook Attached once on mount, cleaned up once on unmount.
  // Wave U2 (#19): the key→action map and the guards live in the
  // pure, unit-tested features/scoring/keyboardScoring module;
  // every action dispatches to the SAME handler the pad button
  // calls (handleScoreRun / the modifier toggle / handleUndo /
  // handleSwapStrike) — no parallel scoring path. Changes from
  // the original inline map: D (dot), Y (wide), N (no ball) and
  // Backspace (undo) added; W now TOGGLES the wicket modifier
  // exactly like the pad's Wicket button (was: arm-only); presses
  // are ignored while any dialog is open, while Ctrl/Cmd/Alt is
  // held, and while the pad is disabled (claim held by another
  // scorer — the handlers refuse too, this is the first gate).
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setShowMatchInfoModal(false);
        setShowPenaltyModal(false);
        setShowRetireModal(false);
        setShowWicketModal(false);
        setShowPlayerSelectModal(false);
        setSelectedBatsman(null);
        setSelectedBowler(null);
        setEditingBallInfo(null);
        setShowDlsModal(false);
        setShowKbdLegend(false);
        return;
      }

      const action = mapScoringKey(e.key);
      if (!action) return;

      const target = e.target as HTMLElement | null;
      const currentEng = engineRef.current;
      const allowed = shouldHandleScoringKey({
        targetTagName: target?.tagName ?? null,
        isContentEditable: !!target?.isContentEditable,
        modalOpen: padBlockedRef.current,
        hasModifier: e.ctrlKey || e.metaKey || e.altKey,
        scoringLocked: scoringLockedRef.current,
        hasEngine: !!currentEng,
        inningsOver: !!currentEng?.isInningsOver,
        overComplete: !!currentEng?.currentInnings.isOverComplete,
      });
      if (!allowed) return;

      e.preventDefault();
      switch (action.type) {
        case 'runs':
          handlersRef.current.handleScoreRun?.(action.runs);
          break;
        case 'toggleExtra':
          handlersRef.current.toggleExtraFlag?.(action.flag);
          break;
        case 'undo':
          handlersRef.current.handleUndo?.();
          break;
        case 'swapStrike':
          handlersRef.current.handleSwapStrike?.();
          break;
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Multi-scorer (3.1b): apply a MatchSharingService result —
  // replace the sharing view AND mirror the fields onto the
  // live engine, whose toScorecard() carriage (3.1a) would
  // otherwise persist the stale list/claim on the next ball.
  const applySharingChange = useCallback(
    (updated: MatchScorecard): void => {
      sharingMatchRef.current = updated;
      setSharingMatch(updated);
      const eng = engineRef.current;
      if (eng) {
        eng.scorerUids = updated.scorerUids ? [...updated.scorerUids] : undefined;
        eng.activeScorerUid = updated.activeScorerUid;
      }
    },
    [],
  );

  // The hand-off: a listed scorer takes the scoring claim.
  const handleTakeOverScoring = useCallback(async (): Promise<void> => {
    if (!matchId || !myUid) return;
    const result = await MatchSharingService.claimScoring(matchId, myUid);
    if (result.ok) {
      applySharingChange(result.match);
      showAppToast(t('share_claim_taken', 'You are now scoring this match'));
    } else {
      showAppToast(t(sharingReasonKey(result.reason), result.reason));
    }
  }, [matchId, myUid, applySharingChange, t]);

  const battingSquad = useMemo(() => {
    if (!engine) return [];
    return squadNamesForTeam(engine, savedTeams, engine.currentInnings.team);
  }, [engine, savedTeams]);

  const bowlingSquad = useMemo(() => {
    if (!engine) return [];
    return squadNamesForTeam(engine, savedTeams, engine.currentInnings.bowlingTeam);
  }, [engine, savedTeams]);

  // Innings-transition picker: the SECOND innings' squads — the
  // chase's batting side is the first innings' bowling team, its
  // fielding side is the first innings' batting team. Same sources
  // as the mid-innings squads above (squadNamesForTeam).
  const inn2BattingSquad = useMemo(() => {
    if (!engine) return [];
    // Bug Hunt 7: deduped like the mid-innings lists — a saved
    // squad with the same name twice rendered duplicate rows with
    // duplicate React keys/testids in this picker.
    return dedupeSquadNames(squadNamesForTeam(engine, savedTeams, engine.firstInnings.bowlingTeam));
  }, [engine, savedTeams]);

  const inn2FieldingSquad = useMemo(() => {
    if (!engine) return [];
    return dedupeSquadNames(squadNamesForTeam(engine, savedTeams, engine.firstInnings.team));
  }, [engine, savedTeams]);

  // Bug Hunt 7: the squad ENTRIES for the transition picks, so
  // handleStartSecondInnings can resolve and stamp stable ids.
  const inn2BattingPlayers = useMemo(() => {
    if (!engine) return [];
    return squadPlayersForTeam(engine, savedTeams, engine.firstInnings.bowlingTeam);
  }, [engine, savedTeams]);

  const inn2FieldingPlayers = useMemo(() => {
    if (!engine) return [];
    return squadPlayersForTeam(engine, savedTeams, engine.firstInnings.team);
  }, [engine, savedTeams]);

  // The two chase openers must be two different people: whichever
  // partner is already named is ineligible in the other slot's
  // picker (the modal's manual entry honours the same map).
  const inn2Ineligible = useMemo<IneligiblePlayerInfo[]>(() => {
    if (!inn2PickTarget || inn2PickTarget === 'bowler') return [];
    const other = inn2PickTarget === 'striker' ? inn2NonStriker : inn2Striker;
    const clean = cleanPlayerName(other || '');
    if (!clean) return [];
    return [{ name: clean, reason: 'Opening Partner' }];
  }, [inn2PickTarget, inn2Striker, inn2NonStriker]);

  // Phase 1 (Player ID): the squad ENTRIES behind battingSquad /
  // bowlingSquad — same source selection as those name projections,
  // but keeping the stable ids so a scorer's pick can be resolved to
  // an identity (see resolvePickedPlayerId).
  const battingSquadPlayers = useMemo<TeamPlayer[]>(() => {
    if (!engine) return [];
    const currentInn = engine.currentInnings;
    const found = savedTeams.find(
      (t) => t.name.trim().toLowerCase() === currentInn.team.trim().toLowerCase()
    );
    if (found && Array.isArray(found.players) && found.players.length > 0) {
      return normalizeSquadPlayers(found.players);
    }
    if (currentInn.team === engine.teamA && engine.advancedSettings?.teamASquad) {
      return normalizeSquadPlayers(engine.advancedSettings.teamASquad);
    }
    if (currentInn.team === engine.teamB && engine.advancedSettings?.teamBSquad) {
      return normalizeSquadPlayers(engine.advancedSettings.teamBSquad);
    }
    return [];
  }, [engine, savedTeams]);

  const bowlingSquadPlayers = useMemo<TeamPlayer[]>(() => {
    if (!engine) return [];
    const currentInn = engine.currentInnings;
    const found = savedTeams.find(
      (t) => t.name.trim().toLowerCase() === currentInn.bowlingTeam.trim().toLowerCase()
    );
    if (found && Array.isArray(found.players) && found.players.length > 0) {
      return normalizeSquadPlayers(found.players);
    }
    if (currentInn.bowlingTeam === engine.teamA && engine.advancedSettings?.teamASquad) {
      return normalizeSquadPlayers(engine.advancedSettings.teamASquad);
    }
    if (currentInn.bowlingTeam === engine.teamB && engine.advancedSettings?.teamBSquad) {
      return normalizeSquadPlayers(engine.advancedSettings.teamBSquad);
    }
    return [];
  }, [engine, savedTeams]);

  const availableSquadMembers = useMemo(() => {
    if (!engine) return [];
    const currentInn = engine.currentInnings;

    const unavailableNames = new Set<string>();

    currentInn.players.forEach((p) => {
      if (p.isDismissed || p.isOut) {
        const clean = playerNameKey(p.name);
        if (clean && clean !== 'select player') {
          unavailableNames.add(clean);
        }
      }
    });

    if (currentInn.players[currentInn.strikerIdx]) {
      const clean = playerNameKey(currentInn.players[currentInn.strikerIdx].name);
      if (clean && clean !== 'select player') unavailableNames.add(clean);
    }
    if (currentInn.players[currentInn.nonStrikerIdx]) {
      const clean = playerNameKey(currentInn.players[currentInn.nonStrikerIdx].name);
      if (clean && clean !== 'select player') unavailableNames.add(clean);
    }

    const candidatePool = Array.from(
      new Set([
        ...battingSquad,
        ...currentInn.players.map((p) => cleanPlayerName(p.name)),
      ])
    ).filter((n) => n && n !== 'Select Player' && !n.startsWith('Batter '));

    return candidatePool.filter((n) => !unavailableNames.has(playerNameKey(n)));
  }, [engine, battingSquad]);

  const ineligibleBatters = useMemo(() => {
    if (!engine) return [];
    const currentInn = engine.currentInnings;
    const list: IneligiblePlayerInfo[] = [];

    // Dismissed players
    currentInn.players.forEach((p) => {
      if (p.isDismissed || p.isOut) {
        const clean = cleanPlayerName(p.name);
        if (clean && clean !== 'Select Player' && !clean.startsWith('Batter ')) {
          list.push({ name: clean, reason: 'Dismissed' });
        }
      } else if (
        isRetiredHurt(p) &&
        !engine.canResumeRetiredBatter(batterSlotTarget !== 'nonStriker')
      ) {
        const clean = cleanPlayerName(p.name);
        if (clean && clean !== 'Select Player' && !clean.startsWith('Batter ')) {
          list.push({ name: clean, reason: 'Retired Hurt' });
        }
      }
    });

    // Batters currently at crease
    if (batterSlotTarget === 'striker' && currentInn.players[currentInn.nonStrikerIdx]) {
      const clean = cleanPlayerName(currentInn.players[currentInn.nonStrikerIdx].name);
      if (clean && clean !== 'Select Player') {
        list.push({ name: clean, reason: 'At Crease' });
      }
    } else if (batterSlotTarget === 'nonStriker' && currentInn.players[currentInn.strikerIdx]) {
      const clean = cleanPlayerName(currentInn.players[currentInn.strikerIdx].name);
      if (clean && clean !== 'Select Player') {
        list.push({ name: clean, reason: 'At Crease' });
      }
    } else if (batterSlotTarget === 'incoming') {
      const nonStrikerClean = cleanPlayerName(currentInn.players[currentInn.nonStrikerIdx]?.name);
      if (nonStrikerClean && nonStrikerClean !== 'Select Player') {
        list.push({ name: nonStrikerClean, reason: 'At Crease' });
      }
    }

    return list;
  }, [engine, batterSlotTarget]);

  const ineligibleBowlers = useMemo(() => {
    if (!engine) return [];
    const currentInn = engine.currentInnings;
    const list: IneligiblePlayerInfo[] = [];

    const allBowlers = Array.from(
      new Set([
        ...bowlingSquad,
        ...currentInn.bowlers.map((b) => cleanPlayerName(b.name)),
      ])
    ).filter(Boolean);

    allBowlers.forEach((name) => {
      const validation = engine.validateBowlerSelection(
        name,
        resolvePickedPlayerId(name, currentInn.bowlers, bowlingSquadPlayers)
      );
      if (!validation.allowed) {
        const existing = currentInn.bowlers.find(
          (b) => playerNameKey(b.name) === playerNameKey(name)
        );
        const completedOvers = existing ? Math.floor(existing.ballsBowled / 6) : 0;
        const maxAllowed = engine.getMaxBowlerLimit();
        const isLimitReached = completedOvers >= maxAllowed;
        list.push({
          name,
          reason: isLimitReached ? `Max Limit (${completedOvers}/${maxAllowed} ov)` : 'Prev Over',
        });
      }
    });

    return list;
  }, [engine, bowlingSquad, bowlingSquadPlayers]);

  const bowlerFiguresMap = useMemo(() => {
    if (!engine) return {};
    const map: Record<string, BowlerFigureInfo> = {};
    engine.currentInnings.bowlers.forEach((b) => {
      const clean = playerNameKey(b.name);
      map[clean] = {
        overs: `${Math.floor(b.ballsBowled / 6)}.${b.ballsBowled % 6}`,
        maidens: b.maidens,
        runs: b.runs,
        wickets: b.wickets,
      };
    });
    return map;
  }, [engine]);

  // Automated live DLS par score calculation for 2nd innings (placed before early returns)
  const isDlsApplied = Boolean(engine?.advancedSettings?.dlsApplied);

  const liveDls = useMemo(() => {
    if (!isDlsApplied || !engine || engine.currentInningsNumber !== 2 || !engine.firstInnings) return null;
    const currentInn = engine.currentInnings;
    const originalOvers = engine.advancedSettings?.originalTotalOvers || engine.totalOvers;
    const team1TotalRuns = engine.firstInnings.totalRuns;
    const team2OversAvailable = engine.totalOvers;
    const team2WicketsLost = currentInn.totalWickets;
    const team2CurrentRuns = currentInn.totalRuns;
    const team2CurrentOversBowled = DlsEngine.ballsToOversNotation(currentInn.totalBalls);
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
  }, [isDlsApplied, engine]);

  // F4-04: a failed load gets an explicit error state (with a way
  // back) instead of the loading skeleton forever.
  if (loadError) {
    return (
      <div className="text-center p-12 space-y-3">
        <h2 className="font-bold text-h3">{t('center_load_error', 'Could Not Load This Match')}</h2>
        <p className="text-caption text-[var(--muted-foreground)]">
          {t('summary_load_error_desc', 'Something went wrong while reading the match from this device.')}
        </p>
        <Link href="/matches/history" className="font-bold hover:underline text-emerald-600">
          {t('summary_back_matches', 'Back to Matches')}
        </Link>
      </div>
    );
  }

  if (loading || !engine) {
    return (
      <div className="py-2 sm:py-4">
        {showSkeleton ? <ScorePageSkeleton /> : null}
      </div>
    );
  }

  const inn = engine.currentInnings;
  const striker = inn.players[inn.strikerIdx];
  const nonStriker = inn.players[inn.nonStrikerIdx];
  const currentBowler = inn.bowlers[inn.currentBowlerIdx];

  const crr = currentRunRate(inn.totalRuns, inn.totalBalls);
  const remainingBalls = Math.max(0, engine.totalOvers * 6 - inn.totalBalls);
  const neededRuns = engine.targetScore > 0 ? Math.max(0, engine.targetScore - inn.totalRuns) : 0;
  const rrr = requiredRunRate(neededRuns, remainingBalls);

  // Wagon Wheel Phase 4: point the zone prompt at the ball just
  // scored (the last BALL_SCORED in the cloned log). Wides, byes and
  // leg-byes never prompt — no shot direction exists for them. The
  // orientation defaults from the facer's recorded batting hand.
  const armZonePrompt = (cloned: EventSourcedMatchEngine) => {
    // Wagon Wheel capture is opt-in per device (default OFF):
    // with the preference off the prompt never arms.
    if (!wagonEnabledRef.current) {
      setZonePrompt(null);
      return;
    }
    const counts = new Map<number, number>();
    const legalCounts = new Map<number, number>();
    let totalBalls = 0;
    let last: {
      inningsNumber: number;
      index: number;
      legalIndex: number;
      payload: Record<string, unknown>;
    } | null = null;
    for (const ev of cloned.events) {
      if (ev.type !== 'BALL_SCORED') continue;
      totalBalls += 1;
      const n = typeof ev.payload.inningsNumber === 'number' ? ev.payload.inningsNumber : 1;
      const idx = counts.get(n) ?? 0;
      counts.set(n, idx + 1);
      // Bug Hunt 7 (2026-12-08): the picker's "Ball O.B" label must
      // count LEGAL deliveries — wides and no-balls do not advance
      // the over, so the old all-events index announced the wrong
      // delivery after any extra.
      const legalIdx = legalCounts.get(n) ?? 0;
      if (!ev.payload.isWide && !ev.payload.isNoBall) {
        legalCounts.set(n, legalIdx + 1);
      }
      last = {
        inningsNumber: n,
        index: idx,
        legalIndex: legalIdx,
        payload: ev.payload as Record<string, unknown>,
      };
    }
    if (!last) {
      setZonePrompt(null);
      return;
    }
    // Bug Hunt 7 (2026-12-08): a ball the engine silently REFUSED
    // (innings/over already complete — scoreBall returns undefined
    // and appends nothing) must not re-arm the picker for the
    // PREVIOUS ball: a tap would stamp a zone onto a ball the
    // scorer had already annotated or deliberately Skipped. Only
    // arm when the log actually grew past the last armed ball.
    if (totalBalls <= armedBallCountRef.current) {
      setZonePrompt(null);
      return;
    }
    const p = last.payload;
    if (p.isWide || p.isByes || p.isLegByes) {
      setZonePrompt(null);
      return;
    }
    // TAIMUR (2026-12-08): a DOT ball never prompts — when no run
    // came off the bat there is no shot direction to record (this
    // also covers wicket balls with no completed runs).
    if (typeof p.runsScored !== 'number' || p.runsScored <= 0) {
      setZonePrompt(null);
      return;
    }
    const innData = last.inningsNumber === 2 ? cloned.secondInnings : cloned.firstInnings;
    const strikerName = typeof p.striker === 'string' ? p.striker : '';
    // Bug Hunt 7 (2026-12-08): resolve the facer by the payload's
    // stamped strikerPlayerId FIRST — the old name-only lookup
    // picks the wrong record when two teammates share a name (a
    // known population in this app), and a wrong record's hand
    // mirrors the field, so the scorer's tap records the mirrored
    // (wrong) zone. Name-key remains the fallback for legacy logs.
    const strikerId = typeof p.strikerPlayerId === 'string' ? p.strikerPlayerId : '';
    const facer =
      (strikerId
        ? innData?.players?.find((pl) => pl.playerId === strikerId)
        : undefined) ??
      innData?.players?.find((pl) => playerNameKey(pl.name) === playerNameKey(strikerName));
    armedBallCountRef.current = totalBalls;
    setZonePrompt({
      inningsNumber: last.inningsNumber,
      ballIndex: last.index,
      legalBallIndex: last.legalIndex,
      runs: typeof p.runsScored === 'number' ? p.runsScored : 0,
      strikerName,
      leftHanded: /left/i.test(facer?.battingHand ?? ''),
    });
  };

  const clearZonePrompt = () => {
    setZonePrompt(null);
  };

  const handleZoneSkip = () => clearZonePrompt();

  // TAIMUR 2026-12-06: a zone tap SELECTS AND COMPLETES — the
  // zone is recorded and the prompt dismisses in one tap; there
  // is no separate Confirm step.
  const handleZonePick = (zone: number) => {
    if (!engine || !zonePrompt) return;
    if (engine.setBallShotZone(zonePrompt.inningsNumber, zonePrompt.ballIndex, zone)) {
      // The attach mutates an old event in place — the delta saver
      // cannot see it, so force a full event save (the same reset
      // the historical ball edit performs).
      lastSavedEventIndexRef.current = 0;
      const cloned = engine.clone();
      setEngine(cloned);
      persistState(cloned);
    }
    clearZonePrompt();
  };

  // The Match Info modal's Wagon Wheel switch: flips the
  // per-device preference (persisted via wagonWheelFlag) and
  // drops any prompt already on screen when turning off.
  const handleToggleWagonWheel = () => {
    const next = !wagonEnabledRef.current;
    wagonEnabledRef.current = next;
    setWagonEnabled(next);
    setWagonWheelEnabled(next);
    if (!next) clearZonePrompt();
  };

  // Wave P (#21): keep the stable delegates pointed at the current
  // implementations (see the hooks-region note).
  zonePickImplRef.current = handleZonePick;
  zoneSkipImplRef.current = handleZoneSkip;

  // Scoring Handler
  // NOTE: there is deliberately NO time-based lockout here. A shared 200 ms
  // lockout across score/confirm-out/undo silently discarded legitimate
  // fast taps (e.g. two quick singles, or a run immediately after opening
  // the wicket flow) with no feedback — balls simply went missing. Each tap
  // is a discrete scoring intent; accidental duplicates are visible and
  // undoable, silent drops were neither.
  const handleScoreRun = (runs: number) => {
    // Multi-scorer gate (3.1b): a listed scorer without the
    // claim cannot score — the keypad is disabled visually and
    // this refuses the keyboard / programmatic paths too.
    if (scoringLockedRef.current) return;
    if (extraFlag === 'wicket') {
      setPendingRunForWicket(runs);
      setShowWicketModal(true);
      return;
    }

    const isWide = extraFlag === 'wide';
    const isNoBall = extraFlag === 'no_ball';
    const isByes = extraFlag === 'bye';
    const isLegByes = extraFlag === 'leg_bye';

    const scoreResult = engine.scoreBall({
      runsScored: runs,
      isWide,
      isNoBall,
      isByes,
      isLegByes,
      isWicket: false,
    });

    if (scoreResult === 'bowler-limit') {
      // Bug hunt C-5: the engine refused the ball because the
      // current bowler is at the (possibly DLS-reduced) over
      // limit. Nothing was scored — tell the scorer instead of
      // letting the keypad look frozen.
      setExtraFlag('none');
      setToastMessage(
        t('score_bowler_limit_reached', 'This bowler has reached the over limit — please change the bowler.')
      );
      return;
    }

    if (runs === 4) {
      HapticFeedbackService.boundaryFour();
    } else if (runs === 6) {
      HapticFeedbackService.boundarySix();
    } else {
      HapticFeedbackService.light();
    }

    setExtraFlag('none');
    const cloned = engine.clone();
    setEngine(cloned);
    persistState(cloned);
    armZonePrompt(cloned);

    // Check if innings concluded
    checkInningsCompletion(cloned);
  };

  const handleConfirmOut = (payload: OutConfirmPayload) => {
    if (scoringLockedRef.current) return;
    HapticFeedbackService.wicket();

    // Bug hunt 2026-11-26 C-M6: 'Retired Hurt' is not a dismissal
    // (Laws; Ultimate F1). The wicket modal lists it among the
    // dismissal types, but confirming it must go through the
    // dedicated retire flow — scoring it as a wicket cost the team
    // a wicket and marked the batter out. (The engine also converts
    // any other path that routes it into scoreBall as a wicket.)
    if (payload.dismissalType === 'Retired Hurt') {
      const retired = engine.retirePlayer(payload.isStrikerOut, 'Retire Hurt');
      setShowWicketModal(false);
      setExtraFlag('none');
      setDismissalType('Bowled');
      if (retired) {
        const cloned = engine.clone();
        setEngine(cloned);
        persistState(cloned);
        checkInningsCompletion(cloned);
      }
      return;
    }

    // Bug Hunt 7 (2026-12-08): the OutModal's squad chips exclude
    // the partner and dismissed batters, but its free-text entry
    // accepted ANY name — typing the partner (or a dismissed
    // batter, or the man just out) created a duplicate person at
    // the crease, and resolvePickedPlayerId then stamped the
    // at-crease record's own id onto the duplicate. Refuse those
    // names here; the modal stays open so the scorer can correct
    // the entry. Retired-hurt batters are NOT blocked — they may
    // legitimately return.
    if (payload.newBatsmanName) {
      const key = playerNameKey(payload.newBatsmanName);
      const innNow = engine.currentInnings;
      const outIdx = payload.isStrikerOut ? innNow.strikerIdx : innNow.nonStrikerIdx;
      const partnerIdx = payload.isStrikerOut ? innNow.nonStrikerIdx : innNow.strikerIdx;
      const clashesCrease =
        (innNow.players[partnerIdx] && playerNameKey(innNow.players[partnerIdx].name) === key) ||
        (innNow.players[outIdx] && playerNameKey(innNow.players[outIdx].name) === key);
      const clashesDismissed = innNow.players.some(
        (p) => p.isDismissed && playerNameKey(p.name) === key
      );
      if (clashesCrease || clashesDismissed) {
        setToastMessage(
          t('score_batter_unavailable', 'That player is already at the crease or has already batted in this innings.')
        );
        return;
      }
    }

    // Phase 1 (Player ID): stamp the incoming batter's stable id
    // when the identity sources agree on exactly one (see
    // resolvePickedPlayerId); when they don't, newBatsmanId stays
    // undefined and the engine's legacy name lookup applies.
    const newBatsmanId = payload.newBatsmanName
      ? resolvePickedPlayerId(payload.newBatsmanName, engine.currentInnings.players, battingSquadPlayers)
      : undefined;

    const scoreResult = engine.scoreBall({
      runsScored: payload.runsScored,
      isWicket: true,
      dismissalType: payload.dismissalType,
      fielderName: payload.fielderName,
      newBatsmanName: payload.newBatsmanName,
      newBatsmanId,
      newBatsmanHand: payload.newBatsmanHand,
      isStrikerOut: payload.isStrikerOut,
      isWide: payload.isWide,
      isNoBall: payload.isNoBall,
      isByes: payload.isByes,
      isLegByes: payload.isLegByes,
    });

    if (scoreResult === 'bowler-limit') {
      // Bug hunt C-5: same refusal as the run keypad — the wicket
      // was not recorded; close the flow and explain why.
      setShowWicketModal(false);
      setExtraFlag('none');
      setDismissalType('Bowled');
      setToastMessage(
        t('score_bowler_limit_reached', 'This bowler has reached the over limit — please change the bowler.')
      );
      return;
    }

    setShowWicketModal(false);
    setExtraFlag('none');
    setDismissalType('Bowled');
    const cloned = engine.clone();
    setEngine(cloned);
    persistState(cloned);
    armZonePrompt(cloned);

    // If incoming batter was not selected in OutModal, automatically open squad batter selector
    const isLastWkt = cloned.currentInnings.totalWickets >= cloned.maxWickets;
    if (!payload.newBatsmanName && !isLastWkt) {
      openBatterSelector(payload.isStrikerOut ? 'striker' : 'nonStriker');
    }

    checkInningsCompletion(cloned);
  };

  const handleUndo = () => {
    if (scoringLockedRef.current) return;
    const success = engine.undo();
    if (success) {
      // The prompt's ball may be the one just removed — drop it.
      clearZonePrompt();
      // Bug Hunt 7: the log shrank — re-baseline the armed-ball
      // guard so re-scoring the undone ball can arm the picker.
      armedBallCountRef.current = engine.events.filter((e) => e.type === 'BALL_SCORED').length;
      lastSavedEventIndexRef.current = 0;
      const cloned = engine.clone();
      setEngine(cloned);
      persistState(cloned);
    }
  };

  const handleSwapStrike = () => {
    if (scoringLockedRef.current) return;
    engine.swapStrike();
    const cloned = engine.clone();
    setEngine(cloned);
    persistState(cloned);
  };

  // Wave U2 (#19): the ONE modifier-toggle implementation — the
  // pad buttons in both trees call it, and the keyboard handler
  // dispatches to it, so a key press and a tap can never diverge.
  // Tapping the armed flag again disarms it (the buttons' original
  // inline behaviour, preserved verbatim). A plain function like
  // its neighbours (handlersRef is re-synced every render anyway);
  // a useCallback here trips rules-of-hooks because this handler
  // block sits after the component's loading early-return.
  const handleToggleExtraFlag = (flag: ExtraFlag) => {
    setExtraFlag((prev) => (prev === flag ? 'none' : flag));
  };

  // Synchronize keyboard handlers ref on every render without reattaching listeners
  handlersRef.current = {
    handleScoreRun,
    handleUndo,
    handleSwapStrike,
    toggleExtraFlag: handleToggleExtraFlag,
  };

  const handleChangeBowler = (bowlerName: string) => {
    const formatted = cleanPlayerName(bowlerName).trim();
    if (!formatted) return;

    // Phase 1 (Player ID): the picked bowler's stable id when
    // unambiguous, so validation and the change resolve id-first
    // (two same-named bowlers no longer share one spell record).
    const bowlerPlayerId = resolvePickedPlayerId(formatted, engine.currentInnings.bowlers, bowlingSquadPlayers);

    const validation = engine.validateBowlerSelection(formatted, bowlerPlayerId);
    if (!validation.allowed) {
      setBowlerError(validation.reason || 'This bowler is not permitted to bowl.');
      setToastMessage(validation.reason || 'This bowler is not permitted to bowl.');
      return;
    }

    const previousBowlerName = engine.currentInnings.bowlers[engine.currentInnings.currentBowlerIdx]?.name ?? '';
    const pickedRetiredHurt = engine.currentInnings.bowlers.some(
      (b) => b.retiredHurt && playerNameKey(b.name) === playerNameKey(formatted)
    );
    const res = engine.changeBowler(formatted, bowlerPlayerId, bowlerChangeMode ? { reason: bowlerChangeMode } : undefined);
    if (!res.success) {
      setBowlerError(res.reason || 'Unable to assign bowler.');
      setToastMessage(res.reason || 'Unable to assign bowler.');
      return;
    }

    setBowlerError(null);
    setShowPlayerSelectModal(false);
    const cloned = engine.clone();
    setEngine(cloned);
    persistState(cloned);
    if (bowlerChangeMode === 'retired-hurt') {
      const line = bowlerRetiredHurtCommentary(cleanPlayerName(previousBowlerName), formatted);
      setToastMessage(language === 'bn' ? line.bn : line.en);
    } else if (pickedRetiredHurt) {
      setToastMessage(`${formatted} ${t('score_bowler_hurt_reminder', 'was retired hurt earlier — confirm he is fit to bowl.')}`);
    }
    setBowlerChangeMode(null);
  };

  const handleSelectSquadPlayer = (playerName: string) => {
    if (!engine) return;
    const formatted = cleanPlayerName(playerName).trim();
    if (!formatted) return;

    if (playerSelectType === 'batter') {
      const currentInn = engine.currentInnings;

      // L4: picking a retired-hurt batter resumes his original record
      // instead of renaming the placeholder slot, which would split
      // his innings across two records.
      const rhCandidate = currentInn.players.find(
        // Bug Hunt 7 (2026-12-08): canonical key, like every other
        // identity check — the old exact clean-name compare missed
        // case/whitespace variants ("TAIMUR" vs "Taimur"), so the
        // pick fell through to a rename and split the innings.
        (p) => isRetiredHurt(p) && playerNameKey(p.name) === playerNameKey(formatted)
      );
      if (rhCandidate) {
        const res = engine.resumeRetiredBatter(formatted, batterSlotTarget !== 'nonStriker');
        if (res.success) {
          const cloned = engine.clone();
          setEngine(cloned);
          persistState(cloned);
          setToastMessage(`Batter resumed: ${formatted}`);
        } else {
          setToastMessage(res.error || 'Failed to resume batter.');
        }
        return;
      }

      let targetPlayerId: string | undefined;

      if (batterSlotTarget === 'striker') {
        targetPlayerId = currentInn.players[currentInn.strikerIdx]?.id;
      } else if (batterSlotTarget === 'nonStriker') {
        targetPlayerId = currentInn.players[currentInn.nonStrikerIdx]?.id;
      } else if (batterSlotTarget === 'incoming') {
        targetPlayerId = currentInn.players[currentInn.strikerIdx]?.id;
      }

      if (targetPlayerId) {
        const res = engine.renamePlayer(targetPlayerId, formatted);
        if (res.success) {
          const cloned = engine.clone();
          setEngine(cloned);
          persistState(cloned);
          setToastMessage(`Batter updated: ${formatted}`);
        } else {
          setToastMessage(res.error || 'Failed to update batter.');
        }
      }
    } else {
      // Bowler selection
      const currentInn = engine.currentInnings;
      if (currentInn.isOverComplete || currentInn.thisOverLog.length === 0) {
        handleChangeBowler(formatted);
      } else {
        const activeBowler = currentInn.bowlers[currentInn.currentBowlerIdx];
        if (activeBowler) {
          const res = engine.renamePlayer(activeBowler.id, formatted);
          if (res.success) {
            const cloned = engine.clone();
            setEngine(cloned);
            persistState(cloned);
            setToastMessage(`Bowler updated: ${formatted}`);
          } else {
            setToastMessage(res.error || 'Failed to update bowler.');
          }
        }
      }
    }
  };

  const handleRetirePlayer = (isStrikerOut: boolean, type: 'Retire Out' | 'Retire Hurt') => {
    if (scoringLockedRef.current) return;
    engine.retirePlayer(isStrikerOut, type);
    setShowRetireModal(false);
    const cloned = engine.clone();
    setEngine(cloned);
    persistState(cloned);
    checkInningsCompletion(cloned);
  };

  // F4-12: the raw field value rules. A deliberate 0 stays 0; an
  // empty/invalid field must NOT silently become 5 (the old
  // `Number(penaltyRuns) || 5` fallback did exactly that). 5 is only
  // the field's initial value.
  const parsedPenaltyRuns =
    typeof penaltyRuns === 'string' && penaltyRuns.trim() === '' ? NaN : Number(penaltyRuns);
  const isPenaltyRunsValid = !Number.isNaN(parsedPenaltyRuns) && parsedPenaltyRuns >= 0;

  const handleAwardPenalty = () => {
    if (scoringLockedRef.current) return;
    if (!isPenaltyRunsValid) {
      setToastMessage('Enter a valid number of penalty runs (0 or more) first.');
      return;
    }
    engine.awardPenaltyRuns(parsedPenaltyRuns, awardedToBatting, penaltyReason);
    setShowPenaltyModal(false);
    const cloned = engine.clone();
    setEngine(cloned);
    persistState(cloned);
    checkInningsCompletion(cloned);
  };

  const handleApplyDlsTarget = async (
    revisedTarget: number,
    revisedTotalOvers: number,
    resources?: { team1ResourcePct: number; team2ResourcePct: number; g50: number },
  ) => {
    if (!engine) return;
    if (isNaN(revisedTarget) || revisedTarget <= 0 || isNaN(revisedTotalOvers) || revisedTotalOvers <= 0) {
      setToastMessage('Invalid DLS target calculation');
      return;
    }
    // A DLS revised TARGET only exists once the chase exists. Previously
    // this could be applied during the 1st innings (the modal pre-fills
    // from whatever innings is current), which flipped dlsApplied on and
    // made DLS target/par strips appear for a match where the user never
    // made a genuine 2nd-innings rain application.
    if (engine.currentInningsNumber !== 2) {
      setToastMessage('DLS target can only be applied during the 2nd innings');
      return;
    }
    try {
      engine.applyDlsTarget(revisedTarget, revisedTotalOvers, resources);
      setShowDlsModal(false);
      const cloned = engine.clone();
      setEngine(cloned);
      await persistState(cloned);
      await checkInningsCompletion(cloned);
      setToastMessage('DLS Target applied successfully');
    } catch (err: any) {
      console.error('Failed to apply DLS target', err);
      setToastMessage(err?.message || 'Failed to apply DLS target');
    }
  };

  const handleResetDls = async () => {
    if (!engine) return;
    try {
      engine.resetDls();
      setShowDlsModal(false);
      const cloned = engine.clone();
      setEngine(cloned);
      await persistState(cloned);
      setToastMessage('DLS disabled and standard match restored');
    } catch (err: any) {
      console.error('Failed to reset DLS', err);
      setToastMessage(err?.message || 'Failed to reset DLS');
    }
  };

  const handleConcludeDlsMatch = async () => {
    if (!engine) return;
    try {
      engine.concludeMatchWithDls();
      const cloned = engine.clone();
      setEngine(cloned);
      await persistState(cloned);
      await checkInningsCompletion(cloned);
      // Close only once the conclusion actually persisted — a
      // failure keeps the modal open with the error surfaced.
      setShowDlsModal(false);
    } catch (err: any) {
      console.error('Failed to conclude match with DLS', err);
      showAppToast(
        err?.message || t('dls_conclude_failed', 'Could not conclude the match via DLS. Please try again.'),
        { variant: 'error' }
      );
    }
  };

  const checkInningsCompletion = async (eng: EventSourcedMatchEngine = engine) => {
    if (eng.isMatchCompleted) {
      eng.completeMatch();
      await persistState(eng);

      // Super Over Parent Linkage: Update parent match result & tournament if applicable
      if (eng.advancedSettings?.isSuperOver && eng.advancedSettings?.parentMatchId) {
        try {
          const outcome = eng.calculateResult();
          const parent = await MatchRepository.getMatch(eng.advancedSettings.parentMatchId);
          if (parent) {
            const updatedParent: MatchScorecard = {
              ...parent,
              winner: outcome.winner,
              loser: outcome.loser,
              result: outcome.winner
                ? `${outcome.winner} won via Super Over`
                : 'Super Over Tied',
              superOverMatchId: eng.id,
              superOverResult: {
                winner: outcome.winner || 'Tied',
                resultText: outcome.resultText,
                teamAScore: `${eng.firstInnings?.totalRuns}/${eng.firstInnings?.totalWickets}`,
                teamBScore: `${eng.secondInnings?.totalRuns}/${eng.secondInnings?.totalWickets}`,
              },
            };
            await MatchRepository.updateMatch(updatedParent);

            if (parent.advancedSettings?.tournamentId && parent.advancedSettings?.fixtureId && outcome.winner) {
              const { FeatureHubRepository } = await import('@/infrastructure/storage/FeatureHubRepository');
              const { TournamentEngine } = await import('@/domain/tournament/TournamentEngine');
              const tourney = await FeatureHubRepository.getTournament(parent.advancedSettings.tournamentId);
              if (tourney) {
                const updated = TournamentEngine.recordWinner({
                  tournament: tourney,
                  fixtureId: parent.advancedSettings.fixtureId,
                  winner: outcome.winner,
                });
                await FeatureHubRepository.saveTournament(updated);
              }
            }
          }
        } catch (superErr) {
          console.warn('Super Over parent update error:', superErr);
        }
      }

      router.push(`/matches/summary/${eng.id}`);
    } else if (eng.currentInningsNumber === 1 && eng.isInningsOver) {
      setShowInningsTransitionModal(true);
    }
  };

  // Innings-transition picker routing: the three chase-setup
  // fields open the unified PlayerSelectionModal with the SECOND
  // innings' squads (see inn2BattingSquad / inn2FieldingSquad) and
  // the pick lands back in the matching form state. The picker is
  // a sheet (z 60) and this form is a modal (z 70), so the two swap:
  // the transition modal closes while the picker is up and reopens
  // when it closes — the form state lives here in the client, so
  // nothing is lost (the same pattern as the wicket modal closing
  // before the squad selector opens for an unnamed incoming batter).
  const openInn2Picker = (target: 'striker' | 'nonStriker' | 'bowler') => {
    setInn2PickTarget(target);
    if (target === 'bowler') {
      setPlayerSelectType('bowler');
      setPlayerSelectTitle(t('score_select_opening_bowler', 'Select Opening Bowler'));
    } else {
      setPlayerSelectType('batter');
      setPlayerSelectTitle(
        target === 'striker'
          ? t('score_select_striker', 'Select Striker')
          : t('score_select_non_striker', 'Select Non-Striker')
      );
    }
    setShowInningsTransitionModal(false);
    setShowPlayerSelectModal(true);
  };

  const handleInn2Pick = (playerName: string) => {
    const formatted = cleanPlayerName(playerName).trim();
    if (!formatted) return;
    if (inn2PickTarget === 'striker') setInn2Striker(formatted);
    else if (inn2PickTarget === 'nonStriker') setInn2NonStriker(formatted);
    else if (inn2PickTarget === 'bowler') setInn2Bowler(formatted);
  };

  const handlePlayerSelectClose = () => {
    setShowPlayerSelectModal(false);
    if (inn2PickTarget) {
      setInn2PickTarget(null);
      setShowInningsTransitionModal(true);
    }
  };

  const handleStartSecondInnings = () => {
    // F4-13: placeholders keep the flow unblocked (names stay
    // renameable), but the scorer must be told they were used —
    // previously this happened silently.
    const usedPlaceholderNames = !inn2Striker.trim() || !inn2NonStriker.trim() || !inn2Bowler.trim();
    // Bug Hunt 7: thread the picked players' stable ids into the
    // engine (its openerIds parameter existed but was never
    // passed, and its own squad lookup only consults the match's
    // advancedSettings squads — saved-team squads, the common
    // case, started innings 2 with no playerId at all).
    const openerIds = {
      strikerPlayerId: resolvePickedPlayerId(inn2Striker, [], inn2BattingPlayers),
      nonStrikerPlayerId: resolvePickedPlayerId(inn2NonStriker, [], inn2BattingPlayers),
      bowlerPlayerId: resolvePickedPlayerId(inn2Bowler, [], inn2FieldingPlayers),
    };
    engine.startSecondInnings(
      inn2Striker.trim() || 'Batter 1',
      inn2NonStriker.trim() || 'Batter 2',
      inn2Bowler.trim() || 'Bowler 1',
      inn2StrikerHand,
      inn2NonStrikerHand,
      openerIds
    );
    setShowInningsTransitionModal(false);
    // Bug Hunt 7: the form has been consumed — clear it so a later
    // transition in this page session starts blank (see loadMatch).
    setInn2Striker('');
    setInn2NonStriker('');
    setInn2Bowler('');
    setInn2StrikerHand('Right-hand Batsman');
    setInn2NonStrikerHand('Right-hand Batsman');
    const cloned = engine.clone();
    setEngine(cloned);
    persistState(cloned);
    if (usedPlaceholderNames) {
      showAppToast('Second innings started with placeholder player names — you can rename them anytime from the scorecard.');
    }
  };

  const handleOpenEditBall = (overBallIdx: number) => {
    if (!engine) return;
    const currentInningsEvents = engine.events.filter(
      (e) => e.type === 'BALL_SCORED' && ((e.payload.inningsNumber ?? 1) === engine.currentInningsNumber)
    );
    // F8-A: thisOverLog also holds penalty markers (+5P), which are not
    // BALL_SCORED events — resolve through the ball-only mapping; penalty
    // chips resolve to null and are not editable.
    const targetIdx = resolveEditTargetIndex(
      engine.currentInnings.thisOverLog,
      overBallIdx,
      currentInningsEvents.length
    );
    if (targetIdx !== null) {
      setEditingBallInfo({
        ballEvent: currentInningsEvents[targetIdx],
        ballIndex: targetIdx,
        inningsNumber: engine.currentInningsNumber,
      });
    }
  };

  // Wave P (#21): keep the stable delegate pointed at the current
  // implementation (see the hooks-region note).
  openEditBallImplRef.current = handleOpenEditBall;

  // F4-A: flip spectator visibility and persist through the normal path
  // (engine carries isPublic into toScorecard → Dexie → SyncEngine).
  const handleToggleMatchVisibility = () => {
    if (!engine) return;
    const cloned = engine.clone();
    cloned.isPublic = !cloned.isPublic;
    setEngine(cloned);
    persistState(cloned);
  };

  const handleSaveBallEdit = (ballIndex: number, inningsNumber: number, updatedInput: BallInput) => {
    if (!engine) return;
    const success = engine.editHistoricalBall(ballIndex, inningsNumber, updatedInput);
    if (success) {
      // A replay may have renumbered the prompt's ball — drop it.
      clearZonePrompt();
      lastSavedEventIndexRef.current = 0;
      const cloned = engine.clone();
      setEngine(cloned);
      persistState(cloned);
      checkInningsCompletion(cloned);
    } else {
      // Bug Hunt 7: a refused edit used to fail silently — the
      // modal closed as if saved. Say why.
      setToastMessage(
        t('score_edit_rejected', 'That edit could not be applied — it conflicts with the recorded match.')
      );
    }
  };

  const handleRenamePlayer = async (playerId: string, newName: string): Promise<boolean> => {
    if (!engine) return false;
    const res = engine.renamePlayer(playerId, newName);
    if (!res.success) {
      setToastMessage(res.error || 'Failed to rename player.');
      return false;
    }
    lastSavedEventIndexRef.current = 0;
    const cloned = engine.clone();
    setEngine(cloned);
    await persistState(cloned);
    setToastMessage(`Player name updated to ${res.newName || newName}`);
    setTimeout(() => setToastMessage(null), 3000);

    if (selectedBatsman && (selectedBatsman.player.id === playerId || playerNameKey(selectedBatsman.player.name) === playerNameKey(res.oldName || ''))) {
      setSelectedBatsman({
        ...selectedBatsman,
        player: { ...selectedBatsman.player, name: res.newName || newName },
      });
    }
    if (selectedBowler) {
      const currentB = 'bowler' in selectedBowler ? selectedBowler.bowler : selectedBowler;
      if (
        currentB.id === playerId ||
        playerNameKey(currentB.name) === playerNameKey(res.oldName || '')
      ) {
        if ('bowler' in selectedBowler) {
          setSelectedBowler({
            ...selectedBowler,
            bowler: {
              ...selectedBowler.bowler,
              name: res.newName || newName,
            },
          });
        } else {
          setSelectedBowler({
            ...selectedBowler,
            name: res.newName || newName,
          });
        }
      }
    }
    return true;
  };

  // Batting Intent for Striker
  const strikerBoundaryRunsPct =
    striker && striker.runs > 0
      ? ((striker.fours * 4 + striker.sixes * 6) / striker.runs) * 100
      : 0;
  const strikerControl =
    striker && striker.balls > 0
      ? Math.max(0, 100 - (striker.dotBalls / striker.balls) * 100)
      : 100;
  const strikerIntent = striker
    ? DotBallAnalytics.classifyBattingIntent(
        strikerBoundaryRunsPct,
        strikerControl,
        strikeRate(striker.runs, striker.balls),
        striker.balls
      )
    : 'Balanced';

  // Active Bowler derivations for detail profile modal
  const activeBowler: Bowler | null = selectedBowler
    ? 'bowler' in selectedBowler
      ? selectedBowler.bowler
      : selectedBowler
    : null;

  const bowlerIsCurrentlyBowling: boolean = selectedBowler
    ? 'isCurrentlyBowling' in selectedBowler && selectedBowler.isCurrentlyBowling !== undefined
      ? Boolean(selectedBowler.isCurrentlyBowling)
      : (currentBowler?.id && activeBowler?.id
          ? currentBowler.id === activeBowler.id
          : playerNameKey(currentBowler?.name) === playerNameKey(activeBowler?.name)) && !inn.isOverComplete
    : false;

  const bowlerOngoingOverLog: string[] =
    selectedBowler && 'ongoingOverLog' in selectedBowler && selectedBowler.ongoingOverLog !== undefined
      ? selectedBowler.ongoingOverLog
      : bowlerIsCurrentlyBowling
      ? inn.thisOverLog
      : [];

  const bowlerOngoingMatchOver: number =
    selectedBowler && 'ongoingMatchOver' in selectedBowler && selectedBowler.ongoingMatchOver !== undefined
      ? selectedBowler.ongoingMatchOver
      : Math.floor(inn.totalBalls / 6) + 1;

  const bowlerFallOfWickets: FallOfWicket[] =
    selectedBowler && 'fallOfWickets' in selectedBowler && selectedBowler.fallOfWickets !== undefined
      ? selectedBowler.fallOfWickets
      : inn.fallOfWickets;

  if (activeView === 'matches') {
    return (
      <MatchesPanel
        currentMatchId={matchId ?? ''}
        onClose={closeView}
        onViewScoreboard={() => toggleView('scoreboard')}
      />
    );
  }

  if (activeView === 'advancedAnalytics') {
    return <AdvancedAnalyticsPanel engine={engine} onClose={closeView} />;
  }

  if (activeView === 'scoreboard') {
    return (
      <>
        <IntegratedScoreboard
          engine={engine}
          selectedTheme={selectedTheme}
          onClose={handleCloseScoreboard}
          onSelectBatsman={setSelectedBatsman}
          onSelectBowler={setSelectedBowler}
          initialInnings={engine.currentInningsNumber as 1 | 2}
        />

        {/* ── BATSMAN & BOWLER FULL PROFILE MODALS ── */}
        <BatsmanProfileModal
          player={selectedBatsman?.player || null}
          isOpen={!!selectedBatsman}
          onClose={() => setSelectedBatsman(null)}
          isStriker={selectedBatsman?.isStriker}
          isNonStriker={selectedBatsman?.isNonStriker}
          battingPosition={selectedBatsman?.battingPosition}
          partnerships={selectedBatsman?.partnerships ?? inn.pastPartnerships}
          fallOfWickets={selectedBatsman?.fallOfWickets ?? inn.fallOfWickets}
          bowlerNamesById={bowlerNamesById([engine.firstInnings, engine.secondInnings])}
          onRenamePlayer={handleRenamePlayer}
          matchContext={`${engine.teamA} vs ${engine.teamB} • ${engine.currentInningsNumber === 2 ? '2nd' : '1st'} Innings`}
        />

        <BowlerProfileModal
          bowler={activeBowler}
          isOpen={!!selectedBowler}
          onClose={() => setSelectedBowler(null)}
          isCurrentlyBowling={bowlerIsCurrentlyBowling}
          ongoingOverLog={bowlerOngoingOverLog}
          ongoingMatchOver={bowlerOngoingMatchOver}
          fallOfWickets={bowlerFallOfWickets}
          advancedSettings={engine.advancedSettings}
          onRenamePlayer={handleRenamePlayer}
          matchContext={`${engine.teamA} vs ${engine.teamB} • ${engine.currentInningsNumber === 2 ? '2nd' : '1st'} Innings`}
        />

        <ToastNotification show={!!toastMessage} className="fixed bottom-6 right-6 z-50">
          <div className="bg-emerald-600 text-white font-bold text-xs py-2.5 px-4 rounded-xl shadow-2xl flex items-center gap-2">
            <span>{toastMessage}</span>
            <button
              type="button"
              onClick={() => setToastMessage(null)}
              className="ml-1 text-white/80 hover:text-white"
              aria-label={t('score_close_notification', 'Close notification')}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </ToastNotification>
      </>
    );
  }

  return (
    <>
      {crossTabWarning && (
        <div
          role="alert"
          className="fixed inset-x-3 top-[max(0.75rem,env(safe-area-inset-top))] z-[95] mx-auto flex max-w-lg items-center gap-3 rounded-xl border border-amber-500/40 bg-amber-500/15 px-4 py-3 shadow-lg backdrop-blur-md"
        >
          <p className="min-w-0 flex-1 text-xs font-bold text-amber-700 dark:text-amber-300">
            {language === 'bn'
              ? 'এই ম্যাচটি অন্য একটি ট্যাবে আপডেট হয়েছে। এখানে স্কোর করলে ওই পরিবর্তন হারিয়ে যেতে পারে।'
              : 'This match was updated in another tab. Scoring here may overwrite those changes.'}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="shrink-0 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-extrabold text-white active:scale-95"
          >
            {language === 'bn' ? 'রিলোড' : 'Reload'}
          </button>
          <button
            type="button"
            onClick={() => setCrossTabWarning(false)}
            className="shrink-0 rounded-lg px-2 py-1.5 text-xs font-bold text-amber-700 dark:text-amber-300 active:scale-95"
            aria-label={t('score_dismiss', 'Dismiss')}
          >
            ✕
          </button>
        </div>
      )}
      {/* Bug 14: exactly ONE scorer tree is mounted at a time (isDesktop gate).
          Both trees used to be mounted and only CSS-hidden, so every ball
          re-rendered and re-animated both — the full-screen blinking. All
          state, handlers and modals live outside the trees (page scope and
          the sibling modals after them), so gating loses nothing. */}
      {/* Live Spectating broadcast control lives in the Match Info modal
          (moved 2026-11-30 at TAIMUR's request — the score-screen top stays clean). */}
      {/* Publish-health warning (Phase 1): a read-only status strip,
          NOT a broadcast control — it exists only while ON AIR and
          the last publish is failing, so a silently dead broadcast
          (Nov 2026) can never look like a healthy one again. */}
      {liveOn && liveHealth?.state === 'failing' && (
        <div
          role="alert"
          className="mx-4 mt-3 flex items-center gap-3 rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2.5"
        >
          <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-red-500" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-xs font-bold leading-snug text-red-600 dark:text-red-400">
            {t(
              'score_live_publish_failed_banner',
              'Live is not publishing — viewers are not getting updates',
            )}
            {liveHealth.errorCode ? ` (${liveHealth.errorCode})` : ''}
          </p>
        </div>
      )}
      {/* Multi-scorer claim gate (3.1b): a listed scorer without
          the claim gets the hand-off banner; the claim holder
          gets the "You're scoring" indicator. Renders nothing
          for the owner and for unshared/local matches. */}
      {sharingMatch && (
        <ScoringClaimBanner
          match={sharingMatch}
          currentUid={myUid}
          onTakeOver={handleTakeOverScoring}
        />
      )}
      <RevealGroup reveal={reveal}>
      <RevealItem>
      {!isDesktop && (
      <>
      {/*  MOBILE SCORER COCKPIT (< md: STRICT SINGLE VIEWPORT, ZERO SCROLL)  */}
      {/* Fit programme 2026-12-06: the min-height constant is the
          MEASURED chrome around the cockpit at 393px (sticky
          header ≈57px + content-wrapper padding 6px top and
          bottom ≈ 69px = 4.31rem), so the cockpit exactly fills
          the remaining viewport and the mt-auto utility row lands
          on the last screen row with no document scroll
          (verified by the fit harness). */}
      <div className="flex flex-col select-none overflow-y-auto min-h-[calc(100dvh-4.31rem)] gap-2 pb-2 pt-2 px-screen-x w-full max-w-full overflow-x-hidden">
        {/* 1. TOP COMPACT SCOREBOARD BANNER (EXACT REFERENCE DESIGN RECREATION) */}
        <div
          onClick={handleOpenScoreboard}
          role="button"
          tabIndex={0}
          aria-label={t('panel_view_scoreboard', 'View Scoreboard')}
          onKeyDown={(e) => {
            if (e.currentTarget !== e.target) return;
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              toggleView('scoreboard');
            }
          }}
          title={t('panel_view_scoreboard', 'View Scoreboard')}
          className="cursor-pointer shadow-[0_16px_36px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.12)] relative overflow-hidden shrink-0 transition-[opacity,transform] duration-300 rounded-[26px] sm:rounded-[28px] border border-emerald-500/25 p-3 sm:p-4 text-white"
          data-testid="scoreboard-hero-mobile"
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
            <svg className="absolute inset-0 w-full h-full opacity-[0.07]" viewBox="0 0 600 200" fill="none" preserveAspectRatio="none">
              <circle cx="150" cy="40" r="30" fill={BROADCAST_GREEN} filter="blur(15px)" />
              <circle cx="450" cy="40" r="30" fill={BROADCAST_GREEN} filter="blur(15px)" />
              <path d="M 0 150 Q 300 110 600 150 L 600 200 L 0 200 Z" fill={BRAND_HEX[500]} />
              <line x1="150" y1="40" x2="140" y2="150" stroke="#ffffff" strokeWidth="1.5" strokeOpacity="0.3" />
              <line x1="450" y1="40" x2="460" y2="150" stroke="#ffffff" strokeWidth="1.5" strokeOpacity="0.3" />
            </svg>
          </div>

          <div className="grid items-start grid-cols-[1.18fr_1fr] sm:grid-cols-2 gap-2 sm:gap-3 relative z-10">
            {/*  LEFT SECTION: TEAM / INFO (STRICT MASTER LEFT ALIGNMENT)  */}
            <div className="flex flex-col items-start min-w-0 pr-1 space-y-1 text-left">
              {/* Badges: Super Over or Free Hit if active */}
              {(engine.advancedSettings?.isSuperOver || inn.isFreeHit) && (
                <div className="flex items-center gap-2 flex-wrap pb-0.5">
                  {engine.advancedSettings?.isSuperOver && (
                    <span className="bg-purple-600 text-white font-black text-xs px-2 py-0.5 rounded-full uppercase tracking-wider shrink-0 animate-pulse shadow-xs">
                      {t('score_super_over_badge', '⚡ Super Over')}
                    </span>
                  )}
                  {inn.isFreeHit && (
                    <span className="bg-broadcast-red text-white font-bold text-xs uppercase tracking-wider animate-bounce inline-block px-2 py-0.5 rounded-full shadow-xs">
                      {t('free_hit', 'FREE HIT')}
                    </span>
                  )}
                </div>
              )}

              {/* Team Identity Row: Circular Animated Badge, Team Name, and Live Indicator */}
              <div className="flex items-center gap-2 min-w-0 text-left w-full">
                <div className="relative shrink-0 w-10 h-10 sm:w-14 sm:h-14 rounded-full border-2 border-emerald-400/75 p-0.5 sm:p-1 flex items-center justify-center bg-emerald-950/60 shadow-[0_0_12px_rgba(16,185,129,0.35),inset_0_1px_1px_rgba(255,255,255,0.15)] ring-1 ring-emerald-500/20">
                  <TeamBadgeIcon
                    type={inn.team === engine.teamA ? 'home' : 'away'}
                    size="sm"
                    variant="circle"
                  />
                </div>
                <div className="flex flex-col justify-center min-w-0 flex-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-team-name font-black tracking-tight text-white uppercase leading-tight truncate drop-shadow-xs text-base sm:text-xl">
                      {inn.team || engine.teamA || 'HUNGRY XL'}
                    </span>
                    <span className="flex relative shrink-0 h-2.5 w-2.5 ml-0.5" title={t('score_live_match', 'Live Match')}>
                      <span className="animate-ping absolute inline-flex bg-emerald-400 opacity-60 rounded-full h-full w-full" />
                      <span className="relative inline-flex bg-emerald-400 rounded-full h-2.5 w-2.5 shadow-[0_0_8px_#10b981]" />
                    </span>
                  </div>
                  {/* Innings Label Directly Below Team Name */}
                  <span className="text-sm sm:text-xs font-semibold text-emerald-100/80 tracking-wide leading-tight mt-0.5">
                    {engine.currentInningsNumber === 1 ? '1st Innings' : '2nd Innings'}
                  </span>
                </div>
              </div>

              {/* Single Statistics Pill (Below Innings Label - Target & CRR Swapped) */}
              {engine.currentInningsNumber === 2 && engine.targetScore > 0 ? (
                /* 2nd Innings (Chase): [ TARGET 120 | CRR 7.20 ] (RRR preserved) */
                <div className="flex flex-col items-start gap-1 pt-0.5">
                  <div className="inline-flex items-center flex-wrap rounded-full bg-black/35 border border-emerald-500/25 px-3 py-1 self-start select-none gap-x-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                    <span className="text-xs sm:text-sm font-bold uppercase tracking-wider text-emerald-200/80">
                      {isDlsApplied ? 'DLS TARGET' : 'TARGET'}
                    </span>
                    <span className="text-xs sm:text-sm font-black text-broadcast-green num-font [font-variant-numeric:tabular-nums]">
                      <MotionNumber value={engine.targetScore} />
                    </span>
                    <span className="text-emerald-500/35 font-light text-xs">|</span>
                    <span className="text-xs sm:text-sm font-bold uppercase tracking-wider text-emerald-200/80">
                      CRR
                    </span>
                    <span className="text-xs sm:text-sm font-black text-white num-font [font-variant-numeric:tabular-nums]">
                      {crr.toFixed(2)}
                    </span>
                  </div>

                  {/* Dedicated TOTAL OVERS Display Directly Below TARGET */}
                  <div
                    data-testid="total-overs-display"
                    className="inline-flex items-center rounded-full bg-black/25 border border-emerald-500/20 px-2.5 py-0.5 select-none gap-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
                    title={`Total Scheduled Match Overs: ${Math.max(1, Number(engine.totalOvers) || Number(engine.advancedSettings?.originalTotalOvers) || 20)}`}
                  >
                    <span className="text-xs sm:text-xs font-bold uppercase tracking-wider text-emerald-200/80">
                      OVERS
                    </span>
                    <span className="text-emerald-500/35 font-light text-xs select-none">|</span>
                    <span className="text-sm sm:text-xs font-black text-white num-font [font-variant-numeric:tabular-nums]">
                      {Math.max(1, Number(engine.totalOvers) || Number(engine.advancedSettings?.originalTotalOvers) || 20)}
                    </span>
                  </div>

                  {/* Live DLS Par when applicable (navjank audit M4: this strip
                      existed only in the desktop tree — the phone, the owner's
                      actual device, never showed par/ahead/behind in a chase) */}
                  {isDlsApplied && liveDls && (
                    <div className="inline-flex items-center gap-2 text-sm sm:text-xs font-semibold select-none pt-0.5" title={t('score_dls_title', 'Live DLS Par Score & Rain Stoppage Target')}>
                      <span className="text-cyan-300 font-bold tracking-wider">{t('score_dls_par', 'DLS PAR')}</span>
                      <span className="font-bold num-font text-white [font-variant-numeric:tabular-nums]">{liveDls.parScore}</span>
                      <span className="text-white/40">•</span>
                      {inn.totalRuns > liveDls.parScore ? (
                        <span className="font-bold text-emerald-400">+{inn.totalRuns - liveDls.parScore} {t('score_ahead', 'Ahead')}</span>
                      ) : inn.totalRuns < liveDls.parScore ? (
                        <span className="font-bold text-rose-400">{inn.totalRuns - liveDls.parScore} {t('score_behind', 'Behind')}</span>
                      ) : (
                        <span className="font-bold text-amber-300">{t('score_level', 'Level')}</span>
                      )}
                    </div>
                  )}

                  {/* Runs-required information temporarily hidden per requirements: */}
                  {/* <MotionNumber value={neededRuns} /> */}
                </div>
              ) : (
                /* 1st Innings: [ CRR 7.20 ] (Projected score disabled/hidden per requirements) */
                <div className="inline-flex items-center rounded-full bg-black/35 border border-emerald-500/25 px-3.5 py-1 mt-1.5 self-start select-none shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                  <span className="text-xs sm:text-xs font-bold uppercase tracking-wider text-emerald-200/80 mr-1.5">
                    CRR
                  </span>
                  <span className="text-xs sm:text-sm font-black text-white num-font [font-variant-numeric:tabular-nums]">
                    {crr.toFixed(2)}
                  </span>
                </div>
              )}
            </div>

            {/*  RIGHT SECTION: FROSTED GLASS SCORE PANEL (6/1) & OVER 0.5 | 5 BALLS LEFT  */}
            <div className="flex flex-col justify-between items-center min-w-0 bg-emerald-950/40 dark:bg-black/35 border border-emerald-400/20 rounded-2xl p-2 sm:p-3 shadow-[inset_0_1px_1px_rgba(255,255,255,0.08),0_4px_16px_rgba(0,0,0,0.25)] relative">
              {/* Palette Theme Switcher Button */}
              <button
                type="button"
                onClick={() => {
                  const currIdx = SCOREBOARD_THEMES.findIndex((t) => t.id === selectedTheme.id);
                  const nextTheme = SCOREBOARD_THEMES[(currIdx + 1) % SCOREBOARD_THEMES.length];
                  setSelectedTheme(nextTheme);
                }}
                className="absolute top-2 right-2 w-6 h-6 sm:w-7 sm:h-7 rounded-full border border-emerald-400/25 flex items-center justify-center text-emerald-300/80 hover:text-white hover:bg-emerald-500/20 active:scale-95 transition-all z-10 focus:outline-none focus-visible:ring-1 focus-visible:ring-emerald-500"
                title={t('score_cycle_theme', 'Cycle Scoreboard Theme')}
                aria-label={t('score_cycle_theme', 'Cycle Scoreboard Theme')}
              >
                <Palette className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
              </button>

              {/* Primary Score */}
              <div className="flex flex-col items-center justify-center w-full pt-0.5 pb-0">
                <div className="inline-flex items-baseline justify-center num-font leading-none select-none">
                  <span data-testid="main-score-runs" className="font-black text-4xl sm:text-5xl tracking-tight text-emerald-50 drop-shadow-xs [font-variant-numeric:tabular-nums]">
                    <MotionNumber value={inn.totalRuns} />
                  </span>
                  <span className="text-2xl sm:text-3xl font-light text-emerald-300/40 mx-1 select-none">
                    /
                  </span>
                  <WicketFlashNumber
                    key={`${matchId}-${inn.inningsNumber}`}
                    testId="main-score-wickets"
                    value={inn.totalWickets}
                    className="font-black text-3xl sm:text-4xl tracking-tight [font-variant-numeric:tabular-nums]"
                  />
                </div>
              </div>

              {/* Horizontal Divider */}
              <div className="border-t border-emerald-400/15 w-full my-1" />

              {/* Overs & Balls Left Strip */}
              <div className="flex items-center justify-between w-full text-xs font-semibold select-none px-0.5">
                <div className="flex items-baseline gap-1">
                  <span className="text-xs sm:text-xs font-bold tracking-widest text-emerald-200/90 uppercase">
                    OVER
                  </span>
                  <span className="num-font font-black text-white text-xs sm:text-sm [font-variant-numeric:tabular-nums]">
                    <MotionNumber value={inn.oversString} />
                  </span>
                </div>

                <span className="text-emerald-400/20 font-light text-xs">|</span>

                <div className="flex flex-col items-center">
                  <span className="font-black num-font text-emerald-300 text-xs sm:text-sm leading-none [font-variant-numeric:tabular-nums]">
                    {remainingBalls}
                  </span>
                  <span className="text-[8px] font-bold tracking-widest text-emerald-200/90 uppercase leading-none mt-0.5">
                    {t('score_balls_left', 'Balls Left')}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Dedicated Innings Progress Panel (Chase or 1st Innings) */}
          <div className="w-full mt-2 sm:mt-3 rounded-2xl bg-black/35 border border-emerald-400/15 p-2 sm:p-3 relative z-10 shadow-[inset_0_1px_1px_rgba(255,255,255,0.05)]">
            {engine.currentInningsNumber === 2 && engine.targetScore > 0 ? (
              <TargetProgressBar
                currentRuns={inn.totalRuns}
                targetRuns={engine.targetScore}
                ballsRemaining={remainingBalls}
                totalOvers={engine.totalOvers}
                rrr={rrr}
                isDlsApplied={isDlsApplied}
                isMatchCompleted={engine.isMatchCompleted}
              />
            ) : (
              <MatchProgressBar
                currentBalls={inn.totalBalls}
                totalOvers={engine.totalOvers}
                crr={crr}
              />
            )}
          </div>
        </div>

        {/* 2. CREASE BATTERS & BOWLER PANEL */}
        <div className="bg-[var(--card)] border border-[var(--border)] shadow-elev1 shrink-0 p-3 sm:p-3 rounded-card space-y-1">
          {/* Active Batsmen Table */}
          <ActiveBatsmenTable
            striker={striker}
            nonStriker={nonStriker}
            strikerIdx={inn.strikerIdx}
            nonStrikerIdx={inn.nonStrikerIdx}
            onSelectBatsman={setSelectedBatsman}
            onOpenBatterSelector={handleOpenBatterSelector}
            accentColor={selectedTheme.primary}
          />

          {/* Horizontal Divider */}
          <div className="border-t border-[var(--border)] w-full" />

          {/* Current Bowler Section */}
          <ActiveBowlerTable
            bowler={currentBowler}
            onSelectBowler={setSelectedBowler}
            onOpenBowlerSelector={openBowlerSelector}
            onLongPressBowler={handleLongPressBowler}
            maxOversLimit={engine.advancedSettings?.maxOversPerBowler}
          />
        </div>

        {/* 3. OVER DELIVERIES TIMELINE STRIP + QUICK ACTIONS */}
        {/* One-line strip (TAIMUR, 2026-12-06): the label, the ball
            chips and Undo/Swap all share ONE row — the card is a
            single compact line now (the two-row header + chips stack
            is gone). The chips sit in a nowrap, horizontally
            scrollable middle section (scrollbar hidden): a normal
            over fits whole (6×20px discs + gaps), and an over heavy
            with extras scrolls sideways instead of wrapping, with
            useRecentBallsAutoSlide keeping the newest ball in view.
            Undo/Swap stay pinned and fully tappable at the right. */}
        <div className="bg-[var(--card)] border border-[var(--border)] flex items-center shrink-0 rounded-xl gap-1 min-w-0 px-3 py-2 sm:px-3.5 sm:py-2.5 shadow-elev1">
          <div className="flex items-center shrink-0 text-[var(--foreground)]">
            <span className="text-[12px] sm:text-base font-bold tracking-tight select-none">{t('score_over', 'Over')}</span>
          </div>

          <div
            ref={mobileOverScrollRef}
            data-testid="mobile-over-scroll-container"
            className="flex flex-nowrap items-center gap-1 py-0.5 justify-start min-w-0 flex-1 overflow-x-auto no-scrollbar"
          >
            {inn.thisOverLog.length === 0 ? (
              <span className="italic truncate text-[var(--muted-foreground)] text-xs sm:text-md px-1 select-none">
                {t('score_awaiting_first_ball', 'Awaiting first ball...')}
              </span>
            ) : (
              <AnimatePresence mode="popLayout" initial={false}>
                {inn.thisOverLog.map((ball, idx) => (
                  <OverBallButton
                    key={`over_ball_${idx}_${ball}`}
                    ball={ball}
                    idx={idx}
                    onEdit={handleOpenEditBallStable}
                  />
                ))}
              </AnimatePresence>
            )}
          </div>

          <div className="flex items-center shrink-0 gap-1">
            <button
              type="button"
              onClick={handleUndo}
              disabled={scoringLocked}
              className="btn-secondary !py-1.5 sm:!py-2 !px-2 sm:!px-3 text-[12px] sm:text-sm font-semibold gap-1 sm:gap-2 hover:!border-amber-500/40 text-amber-500 active:scale-95 transition-all disabled:opacity-40"
              title={t('score_undo_title', 'Undo last delivery')}
            >
              <RotateCcw className="w-3 h-3 sm:w-4 sm:h-4 text-amber-500" />
              <span>{t('score_undo', 'Undo')}</span>
            </button>
            <button
              type="button"
              onClick={handleSwapStrike}
              disabled={scoringLocked}
              className="btn-secondary !py-1.5 sm:!py-2 !px-2 sm:!px-3 text-[12px] sm:text-sm font-semibold gap-1 sm:gap-2 hover:!border-emerald-500/40 text-emerald-600 dark:text-emerald-400 active:scale-95 transition-all disabled:opacity-40"
              title={t('score_swap_title', 'Swap Strike')}
            >
              <ArrowRightLeft className="w-3 h-3 sm:w-4 sm:h-4 text-emerald-600 dark:text-emerald-400" />
              <span>{t('score_swap', 'Swap')}</span>
            </button>
          </div>
        </div>

        {/* Over Complete Alert (Inline) */}
        <ToastNotification show={inn.isOverComplete}>
          {inn.isOverComplete && (
            <div className="bg-amber-500/15 border border-amber-500/40 flex items-center justify-between shrink-0 px-3 rounded-xl py-2 gap-2 mt-1">
              <span className="font-extrabold dark:text-amber-400 truncate text-amber-600 text-sm">
                {t('score_over_complete', 'Over complete! Select new bowler.')}
              </span>
              <button
                type="button"
                onClick={openBowlerModal}
                className="btn-primary !bg-amber-500 hover:!bg-amber-400 !text-slate-950 !py-1.5 !px-3 text-xs font-black shrink-0 shadow-none"
              >
                {t('select_bowler', 'Select Bowler')}
              </button>
            </div>
          )}
        </ToastNotification>

        {/* 4. DELIVERY MODIFIERS STRIP (Directly above Run Buttons, NO EMPTY SPACE) */}
        <div className="grid shrink-0 grid-cols-5 gap-2">
          {[
            { id: 'wide', label: language === 'bn' ? t('wide') : 'Wide' },
            { id: 'no_ball', label: language === 'bn' ? t('no_ball') : 'No Ball' },
            { id: 'bye', label: language === 'bn' ? t('bye') : 'Byes' },
            { id: 'leg_bye', label: language === 'bn' ? t('leg_bye') : 'Leg Bye' },
            { id: 'wicket', label: language === 'bn' ? t('out') : 'Wicket' },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={scoringLocked}
              onClick={() => handleToggleExtraFlag(item.id as ExtraFlag)}
              className={`py-2 px-1 xs:px-1.5 rounded-xl text-xs font-extrabold min-h-btn transition-all duration-150 border text-center active:scale-[0.97] leading-tight flex items-center justify-center break-words select-none disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 ${
                extraFlag === item.id
                  ? item.id === 'wicket'
                    ? 'bg-red-600 text-white border-red-500 shadow-sm font-black'
                    : 'bg-amber-500 text-slate-950 border-amber-400 shadow-sm font-black'
                  : 'bg-[var(--muted)] text-[var(--foreground)] border-[var(--border)] hover:bg-muted/80 hover:border-[var(--muted-foreground)]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {/* 5. RUN BUTTONS KEYPAD (3x2 Grid: 0, 1, 2 / 3, 4, 6) */}
        <div className="grid shrink-0 gap-2 grid-cols-3">
          {[
            { run: 0, label: language === 'bn' ? `0 ${t('score_dot', 'Dot')}` : '0 Dot', color: 'bg-[var(--muted)] text-[var(--foreground)] border-[var(--border)] hover:border-[var(--muted-foreground)]' },
            { run: 1, label: language === 'bn' ? `1 ${t('score_single', 'Single')}` : '1 Single', color: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/40 hover:border-emerald-400 dark:hover:border-emerald-600' },
            { run: 2, label: language === 'bn' ? `2 ${t('score_double', 'Double')}` : '2 Double', color: 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-200 border-emerald-300 dark:border-emerald-700/40 hover:border-emerald-500' },
            { run: 3, label: language === 'bn' ? `3 ${t('score_three', 'Three')}` : '3 Three', color: 'bg-emerald-200 dark:bg-emerald-800/40 text-emerald-900 dark:text-emerald-100 border-emerald-400 dark:border-emerald-600/40 hover:border-emerald-600' },
            { run: 4, label: language === 'bn' ? `4 ${t('score_four', 'FOUR')}` : '4 FOUR', color: 'bg-blue-600 hover:bg-blue-500 text-white border-blue-400/80 shadow-md shadow-blue-500/20 active:shadow-blue-500/40' },
            { run: 6, label: language === 'bn' ? `6 ${t('score_six', 'SIX')}` : '6 SIX', color: 'bg-purple-600 hover:bg-purple-500 text-white border-purple-400/80 shadow-md shadow-purple-500/20 active:shadow-purple-500/40' },
          ].map((item) => (
            <button
              key={item.run}
              type="button"
              data-testid={`keypad-run-${item.run}`}
              disabled={inn.isOverComplete || engine.isInningsOver || scoringLocked}
              onClick={(e) => { triggerKeypadCelebration(e.currentTarget, item.run); handleScoreRun(item.run); }}
              onAnimationEnd={(e) => clearKeypadCelebration(e.currentTarget)}
              className={`py-3 sm:py-5 rounded-2xl text-lg font-black min-h-[56px] sm:min-h-[72px] transition-all duration-150 active:scale-[0.93] active:brightness-110 border disabled:opacity-40 disabled:scale-100 disabled:pointer-events-none flex items-center justify-center select-none shadow-xs ${item.color}`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {/* 5b. WAGON WHEEL ZONE PROMPT — mounted ONCE at the modal
            layer (below, next to PlayerSelectionModal) since Bug
            Hunt 7; it used to be mounted here AND in the desktop
            tree, duplicating the fixed overlay in the DOM. */}

        {/* 6. BOTTOM UTILITY & ACTION SECTION (COMPACT & CLEAN, NO REDUNDANT SCOREBOARD BUTTON) */}
        <div className="shrink-0 mt-auto space-y-2 pb-2">
          <div className="grid gap-2 grid-cols-3">
            <button
              type="button"
              onClick={() => setShowRetireModal(true)}
              disabled={scoringLocked}
              className="btn-secondary !text-red-500 hover:!border-red-500/40 !py-2 !rounded-xl text-xs gap-2 disabled:opacity-40"
              title={language === 'bn' ? t('retire') : 'Retire Player'}
            >
              <UserX className="w-3.5 h-3.5 text-red-500" />
              <span className="truncate">{language === 'bn' ? t('retire') : 'Retire'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowPenaltyModal(true)}
              disabled={scoringLocked}
              className="btn-secondary !text-purple-500 hover:!border-purple-500/40 !py-2 !rounded-xl text-xs gap-2 disabled:opacity-40"
              title={language === 'bn' ? t('penalty') : 'Award Penalty'}
            >
              <Flag className="w-3.5 h-3.5 text-purple-500" />
              <span className="truncate">{language === 'bn' ? t('penalty') : 'Penalty'}</span>
            </button>

            {engine.isMatchCompleted ? (
              <button
                type="button"
                onClick={handleDownloadPdf}
                disabled={isExportingPdf}
                aria-busy={isExportingPdf}
                className="btn-primary !py-2 !rounded-xl text-xs gap-2 disabled:opacity-60"
                title={t('summary_download_pdf', 'Download PDF Scorecard')}
              >
                <FileText className="w-3.5 h-3.5" />
                <span className="truncate">{isExportingPdf ? t('center_generating', 'Generating...') : 'PDF'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setShowMatchInfoModal(true)}
                className="btn-secondary !text-blue-500 hover:!border-blue-500/40 !py-2 !rounded-xl text-xs gap-2"
                title={t('center_match_info', 'Match Info')}
              >
                <Info className="w-3.5 h-3.5 text-blue-500" />
                <span className="truncate">{t('score_info', 'Info')}</span>
              </button>
            )}
          </div>
        </div>
      </div>
      </>
      )}

      {isDesktop && (
      <>
      {/*  DESKTOP SCORER WORKSPACE (>= md: EXPANDED 3-PANEL LAYOUT)  */}
      <div className="max-w-7xl mx-auto space-y-4">
        {/*  TOP SCOREBOARD BANNER (EXACT REFERENCE DESIGN RECREATION)  */}
      <div
        onClick={handleOpenScoreboard}
        role="button"
        tabIndex={0}
        aria-label={t('panel_view_scoreboard', 'View Scoreboard')}
        onKeyDown={(e) => {
          if (e.currentTarget !== e.target) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggleView('scoreboard');
          }
        }}
        title={t('panel_view_scoreboard', 'View Scoreboard')}
        className="cursor-pointer shadow-[0_20px_48px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.12)] transition-[opacity,transform] duration-300 relative overflow-hidden rounded-[30px] sm:rounded-[32px] border border-emerald-500/25 p-6 text-white"
        data-testid="scoreboard-hero-desktop"
        style={{
          background: `linear-gradient(135deg, ${selectedTheme.deep} 0%, ${selectedTheme.primary} 60%, ${selectedTheme.secondary} 100%)`,
        }}
      >
        {/* Cricket Stadium Floodlit Atmosphere Backdrop */}
        <div className="absolute inset-0 pointer-events-none overflow-hidden rounded-[30px] sm:rounded-[32px]">
          <div className="absolute -top-14 left-1/2 -translate-x-1/2 w-4/5 h-36 bg-emerald-400/15 blur-3xl rounded-full" />
          <div className="absolute top-2 right-1/4 w-36 h-40 bg-emerald-300/10 rotate-12 blur-2xl" />
          <div className="absolute top-1 left-1/3 w-32 h-36 bg-emerald-300/10 -rotate-12 blur-2xl" />
          <div className="absolute bottom-0 inset-x-0 h-3/5 bg-gradient-to-t from-emerald-600/20 via-emerald-800/10 to-transparent" />
          <svg className="absolute inset-0 w-full h-full opacity-[0.08]" viewBox="0 0 800 240" fill="none" preserveAspectRatio="none">
            <circle cx="200" cy="50" r="40" fill={BROADCAST_GREEN} filter="blur(20px)" />
            <circle cx="600" cy="50" r="40" fill={BROADCAST_GREEN} filter="blur(20px)" />
            <path d="M 0 170 Q 400 125 800 170 L 800 240 L 0 240 Z" fill={BRAND_HEX[500]} />
            <line x1="200" y1="50" x2="190" y2="170" stroke="#ffffff" strokeWidth="1.5" strokeOpacity="0.3" />
            <line x1="600" y1="50" x2="610" y2="170" stroke="#ffffff" strokeWidth="1.5" strokeOpacity="0.3" />
          </svg>
        </div>

        <div className="flex justify-between items-start gap-6 relative z-10">
          {/*  LEFT SECTION: TEAM & MATCH INFO (STRICT MASTER LEFT ALIGNMENT)  */}
          <div className="flex flex-col items-start text-left min-w-0 space-y-2">
            {/* Context badges if active */}
            {(engine.advancedSettings?.isSuperOver || inn.isFreeHit) && (
              <div className="flex items-center gap-2 text-left pb-0.5">
                {engine.advancedSettings?.isSuperOver && (
                  <span className="bg-purple-600 font-extrabold tracking-wider shadow-xs shrink-0 py-0.5 rounded-full text-xs px-2.5 text-white animate-pulse">
                    {t('score_super_over_badge', '⚡ Super Over')}
                  </span>
                )}
                {inn.isFreeHit && (
                  <span className="bg-broadcast-red font-bold uppercase tracking-wider animate-bounce shadow-md shrink-0 py-0.5 rounded-full text-xs px-2.5 text-white">
                    {t('free_hit', 'FREE HIT')}
                  </span>
                )}
              </div>
            )}

            {/* Team Identity Row: Circular Animated Badge, Team Name, and Live Indicator */}
            <div className="flex items-center gap-3 text-left">
              <div className="relative shrink-0 w-16 h-16 rounded-full border-2 border-emerald-400/75 p-1 flex items-center justify-center bg-emerald-950/60 shadow-[0_0_14px_rgba(16,185,129,0.35),inset_0_1px_1px_rgba(255,255,255,0.15)] ring-1 ring-emerald-500/20">
                <TeamBadgeIcon
                  type={inn.team === engine.teamA ? 'home' : 'away'}
                  size="md"
                  variant="circle"
                />
              </div>
              <div className="flex flex-col justify-center min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-2xl sm:text-3xl lg:text-4xl font-black text-white tracking-tight uppercase leading-tight truncate drop-shadow-xs">
                    {inn.team || engine.teamA || 'HUNGRY XL'}
                  </h2>
                  <span className="flex relative shrink-0 h-3 w-3 sm:h-3.5 sm:w-3.5" title={t('score_live_match', 'Live Match')}>
                    <span className="animate-ping absolute inline-flex bg-emerald-400 opacity-60 rounded-full h-full w-full" />
                    <span className="relative inline-flex bg-emerald-400 rounded-full h-3 w-3 sm:h-3.5 sm:w-3.5 shadow-[0_0_10px_#10b981]" />
                  </span>
                </div>
                {/* Innings Label Directly Below Team Name */}
                <span className="text-sm font-semibold text-emerald-100/80 tracking-wide mt-0.5 leading-tight">
                  {engine.currentInningsNumber === 1 ? '1st Innings' : '2nd Innings'}
                </span>
              </div>
            </div>

            {/* Single Statistics Pill (Below Innings Label - Target & CRR Swapped) */}
            {engine.currentInningsNumber === 2 && engine.targetScore > 0 ? (
              /* 2nd Innings (Chase): [ TARGET 120 | CRR 7.20 ] (RRR preserved) */
              <div className="flex flex-col items-start gap-2 pt-1">
                <div className="inline-flex items-center flex-wrap rounded-full bg-black/35 border border-emerald-500/25 px-4 py-1.5 self-start select-none gap-x-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                  <span className="text-xs font-bold uppercase tracking-wider text-emerald-200/80">
                    {isDlsApplied ? 'DLS TARGET' : 'TARGET'}
                  </span>
                  <span className="text-sm sm:text-base font-black text-broadcast-green num-font [font-variant-numeric:tabular-nums]">
                    <MotionNumber value={engine.targetScore} />
                  </span>
                  <span className="text-emerald-500/35 font-light text-xs">|</span>
                  <span className="text-xs font-bold uppercase tracking-wider text-emerald-200/80">
                    CRR
                  </span>
                  <span className="text-sm sm:text-base font-black text-white num-font [font-variant-numeric:tabular-nums]">
                    {crr.toFixed(2)}
                  </span>
                </div>

                {/* Dedicated TOTAL OVERS Display Directly Below TARGET */}
                <div
                  data-testid="total-overs-display"
                  className="inline-flex items-center rounded-full bg-black/25 border border-emerald-500/20 px-3 py-0.5 select-none gap-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
                  title={`Total Scheduled Match Overs: ${Math.max(1, Number(engine.totalOvers) || Number(engine.advancedSettings?.originalTotalOvers) || 20)}`}
                >
                  <span className="text-xs sm:text-xs font-bold uppercase tracking-wider text-emerald-200/80">
                    OVERS
                  </span>
                  <span className="text-emerald-500/35 font-light text-xs select-none">|</span>
                  <span className="text-xs sm:text-sm font-black text-white num-font [font-variant-numeric:tabular-nums]">
                    {Math.max(1, Number(engine.totalOvers) || Number(engine.advancedSettings?.originalTotalOvers) || 20)}
                  </span>
                </div>

                {/* Runs-required information temporarily hidden per requirements: */}
                {/* <MotionNumber value={neededRuns} /> */}

                {/* Live DLS Par when applicable */}
                {isDlsApplied && liveDls && (
                  <div className="inline-flex items-center gap-2 text-xs font-semibold select-none pt-0.5" title={t('score_dls_title', 'Live DLS Par Score & Rain Stoppage Target')}>
                    <span className="text-cyan-300 font-bold tracking-wider">{t('score_dls_par', 'DLS PAR')}</span>
                    <span className="font-bold num-font text-white [font-variant-numeric:tabular-nums]">{liveDls.parScore}</span>
                    <span className="text-white/40">•</span>
                    {inn.totalRuns > liveDls.parScore ? (
                      <span className="font-bold text-emerald-400">+{inn.totalRuns - liveDls.parScore} {t('score_ahead', 'Ahead')}</span>
                    ) : inn.totalRuns < liveDls.parScore ? (
                      <span className="font-bold text-rose-400">{inn.totalRuns - liveDls.parScore} {t('score_behind', 'Behind')}</span>
                    ) : (
                      <span className="font-bold text-amber-300">{t('score_level', 'Level')}</span>
                    )}
                  </div>
                )}
              </div>
            ) : (
              /* 1st Innings: [ CRR 7.20 ] (Projected score disabled/hidden per requirements) */
              <div className="inline-flex items-center rounded-full bg-black/35 border border-emerald-500/25 px-4 py-1.5 mt-1 self-start select-none shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
                <span className="text-xs font-bold uppercase tracking-wider text-emerald-200/80 mr-2">
                  CRR
                </span>
                <span className="text-sm sm:text-base font-black text-white num-font [font-variant-numeric:tabular-nums]">
                  {crr.toFixed(2)}
                </span>
              </div>
            )}
          </div>

          {/*  RIGHT SECTION: FROSTED GLASS MAIN SCORE (6/1) & OVER 0.5 | 5 BALLS LEFT  */}
          <div className="flex flex-col justify-between items-center min-w-[240px] lg:min-w-[280px] bg-emerald-950/40 dark:bg-black/35 border border-emerald-400/20 rounded-2xl p-4 shadow-[inset_0_1px_1px_rgba(255,255,255,0.08),0_4px_16px_rgba(0,0,0,0.25)] relative">
            {/* Top Controls: Theme Picker (+ keyboard legend, U2 #19) */}
            <div className="flex justify-end items-start w-full mb-1 z-10 gap-2">
              <button
                type="button"
                onClick={() => setShowKbdLegend((v) => !v)}
                aria-expanded={showKbdLegend}
                data-testid="keyboard-shortcuts-toggle"
                title={t('score_keyboard_shortcuts', 'Keyboard shortcuts')}
                className="mr-auto flex items-center justify-center gap-2 min-h-11 min-w-11 px-2.5 rounded-xl bg-black/40 border border-emerald-400/30 text-white hover:bg-black/60 transition-colors active:scale-95"
              >
                <Keyboard className="w-4 h-4 text-white/80" />
                <span className="hidden xl:inline text-xs font-bold">
                  {t('score_keyboard_shortcuts', 'Keyboard shortcuts')}
                </span>
              </button>
              <div className="w-32">
                <CompactDropdown
                  value={selectedTheme.id}
                  options={SCOREBOARD_THEMES.map((t) => ({ value: t.id, label: t.name }))}
                  onChange={(themeId) => {
                    const t = SCOREBOARD_THEMES.find((th) => th.id === themeId);
                    if (t) setSelectedTheme(t);
                  }}
                  icon={<Palette className="w-3.5 h-3.5 text-white/80" />}
                  size="sm"
                  buttonClassName="!bg-black/40 !border-emerald-400/30 !text-white hover:!bg-black/60 !py-2 !px-2.5 !rounded-xl !min-h-11"
                  dropdownClassName="!bg-slate-900 !border-emerald-500/20 !text-white !min-w-[140px] shadow-2xl"
                  testId="scoreboard-theme-picker"
                />
              </div>
            </div>

            {/* Primary Score & Overs Block */}
            <div className="flex flex-col items-center justify-center w-full pt-3 pb-1">
              <div className="inline-flex items-baseline justify-center num-font select-none leading-none">
                <span data-testid="main-score-runs" className="font-black text-5xl sm:text-6xl lg:text-7xl tracking-tight text-emerald-50 drop-shadow-xs [font-variant-numeric:tabular-nums]">
                  <MotionNumber value={inn.totalRuns} />
                </span>
                <span className="text-3xl sm:text-4xl lg:text-5xl font-light text-emerald-300/40 mx-2 select-none">
                  /
                </span>
                <WicketFlashNumber
                  key={`${matchId}-${inn.inningsNumber}`}
                  testId="main-score-wickets"
                  value={inn.totalWickets}
                  className="font-black text-4xl sm:text-5xl lg:text-6xl tracking-tight [font-variant-numeric:tabular-nums]"
                />
              </div>
            </div>

            {/* Horizontal Divider */}
            <div className="border-t border-emerald-400/15 w-full my-2.5" />

            {/* Overs & Balls Left Strip */}
            <div className="flex items-center justify-between w-full text-sm font-semibold select-none px-2">
              <div className="flex items-baseline gap-2">
                <span className="text-xs font-bold tracking-widest text-emerald-200/90 uppercase">
                  OVER
                </span>
                <span className="num-font font-black text-white text-base lg:text-lg [font-variant-numeric:tabular-nums]">
                  <MotionNumber value={inn.oversString} />
                </span>
              </div>

              <span className="text-emerald-400/20 font-light text-sm mx-2">|</span>

              <div className="flex flex-col items-center">
                <span className="font-black num-font text-emerald-300 text-base lg:text-lg leading-none [font-variant-numeric:tabular-nums]">
                  {remainingBalls}
                </span>
                <span className="text-xs font-bold tracking-widest text-emerald-200/90 uppercase leading-none mt-0.5">
                  {t('score_balls_left', 'Balls Left')}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Dedicated Innings Progress Panel (Chase or 1st Innings) */}
        <div className="w-full mt-4 rounded-2xl bg-black/35 border border-emerald-400/15 p-4 relative z-10 shadow-[inset_0_1px_1px_rgba(255,255,255,0.05)]">
          {engine.currentInningsNumber === 2 && engine.targetScore > 0 ? (
            <TargetProgressBar
              currentRuns={inn.totalRuns}
              targetRuns={engine.targetScore}
              ballsRemaining={remainingBalls}
              totalOvers={engine.totalOvers}
              rrr={rrr}
              isDlsApplied={isDlsApplied}
              isMatchCompleted={engine.isMatchCompleted}
            />
          ) : (
            <MatchProgressBar
              currentBalls={inn.totalBalls}
              totalOvers={engine.totalOvers}
              crr={crr}
            />
          )}
        </div>
      </div>

      {/* Keyboard shortcuts legend (Wave U2, #19) — toggled from
          the banner's keyboard button; desktop tree only. */}
      {showKbdLegend && (
        <div
          data-testid="keyboard-shortcuts-legend"
          className="bg-[var(--card)] border border-[var(--border)] shadow-elev1 rounded-xl p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-sm flex items-center gap-2">
              <Keyboard className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              {t('score_keyboard_shortcuts', 'Keyboard shortcuts')}
            </span>
            <button
              type="button"
              onClick={() => setShowKbdLegend(false)}
              aria-label={t('dismiss', 'Dismiss')}
              className="flex items-center justify-center min-h-11 min-w-11 -mr-2 -my-2 rounded-full text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--muted)] transition-colors active:scale-95"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <dl className="grid sm:grid-cols-2 gap-x-6 gap-y-2 mt-2 text-sm">
            {[
              { keys: ['0', '1', '2', '3', '4', '6'], label: t('score_kbd_runs', 'Runs') },
              { keys: ['D'], label: t('score_kbd_dot', 'Dot ball') },
              { keys: ['W'], label: t('score_kbd_wicket', 'Wicket — arm, then press the runs') },
              { keys: ['Y'], label: t('score_kbd_wide', 'Wide') },
              { keys: ['N'], label: t('score_kbd_noball', 'No Ball') },
              { keys: ['U', '⌫'], label: t('score_kbd_undo', 'Undo last ball') },
              { keys: ['S'], label: t('score_kbd_swap', 'Swap strike') },
              { keys: ['Esc'], label: t('score_kbd_esc', 'Close dialog') },
            ].map((row) => (
              <div key={row.label} className="flex items-center gap-2 min-h-8">
                <dt className="flex items-center gap-1 shrink-0">
                  {row.keys.map((k) => (
                    <kbd
                      key={k}
                      className="inline-flex items-center justify-center min-w-7 px-1.5 py-0.5 rounded-md border border-[var(--border)] bg-[var(--muted)] font-mono text-xs font-bold text-[var(--foreground)]"
                    >
                      {k}
                    </kbd>
                  ))}
                </dt>
                <dd className="text-[var(--muted-foreground)] font-medium">{row.label}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      {/* OVER DELIVERIES TIMELINE STRIP */}
      <div className="bg-[var(--card)] border border-[var(--border)] flex items-center justify-between shadow-elev1 p-3 rounded-xl gap-3">
        <div className="flex items-center font-bold shrink-0 text-sm text-[var(--foreground)]">
          <span className="text-base font-extrabold tracking-tight select-none">{t('score_over', 'Over')}</span>
        </div>

        <div
          ref={desktopOverScrollRef}
          data-testid="desktop-over-scroll-container"
          className="flex flex-nowrap items-center justify-start gap-2 min-w-0 flex-1 py-0.5 overflow-x-auto no-scrollbar"
        >
          {inn.thisOverLog.length === 0 ? (
            <span className="italic text-xs sm:text-sm text-[var(--muted-foreground)] select-none">
              {t('score_awaiting_first_delivery', 'Awaiting first delivery of this over...')}
            </span>
          ) : (
            <AnimatePresence mode="popLayout" initial={false}>
              {inn.thisOverLog.map((ball, idx) => (
                <OverBallButton
                  key={`desktop_over_${idx}_${ball}`}
                  ball={ball}
                  idx={idx}
                  isDesktop
                  onEdit={handleOpenEditBallStable}
                />
              ))}
            </AnimatePresence>
          )}
        </div>

        {/* Swap Strike Action */}
        <button
          type="button"
          onClick={handleSwapStrike}
          disabled={scoringLocked}
          className="shrink-0 btn-secondary !py-1.5 sm:!py-2 !px-3 sm:!px-3.5 text-xs sm:text-sm font-bold gap-2 hover:!border-emerald-500/40 text-emerald-600 dark:text-emerald-400 active:scale-95 transition-all disabled:opacity-40"
          title={t('score_swap_both_title', 'Swap Striker and Non-Striker')}
        >
          <ArrowRightLeft className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
          <span className="hidden sm:inline font-bold">{language === 'bn' ? t('swap_strike') : 'Swap Strike'}</span>
        </button>
      </div>

      {/*  RESPONSIVE SCORER WORKSPACE (DESKTOP 3-PANEL / MOBILE STACK)  */}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,320px),1fr))] gap-5 md:gap-6">
        {/* LEFT / TOP: ACTIVE BATTERS & CURRENT BOWLER CARD */}
        <div className="space-y-3">
          {/* Batters */}
          <div className="bg-[var(--card)] border border-[var(--border)] shadow-elev1 rounded-xl p-3 space-y-2">
            <ActiveBatsmenTable
              striker={striker}
              nonStriker={nonStriker}
              strikerIdx={inn.strikerIdx}
              nonStrikerIdx={inn.nonStrikerIdx}
              onSelectBatsman={setSelectedBatsman}
              onOpenBatterSelector={handleOpenBatterSelector}
              accentColor={selectedTheme.primary}
            />

            {/* Active Partnership */}
            <div className="border-t border-[var(--border)] flex items-center justify-between text-caption pt-1.5 px-1 text-[var(--muted-foreground)]">
              <span>{t('score_partnership', 'Partnership:')}</span>
              <span className="font-bold num-font text-[var(--foreground)]">
                {inn.currentPartnership.runs} {t('modal_runs_word', 'runs')} ({inn.currentPartnership.balls} {t('balls', 'balls')})
              </span>
            </div>
          </div>

          {/* Bowler */}
          <div className="bg-[var(--card)] border border-[var(--border)] shadow-elev1 rounded-xl p-2 sm:p-3">
            <ActiveBowlerTable
              bowler={currentBowler}
              onSelectBowler={setSelectedBowler}
              onOpenBowlerSelector={openBowlerSelector}
            onLongPressBowler={handleLongPressBowler}
              maxOversLimit={engine.advancedSettings?.maxOversPerBowler}
            />
          </div>
        </div>

        {/* CENTER: PRIMARY SCORING PAD KEYPAD */}
        <div className="space-y-5">
          <div className="bg-[var(--card)] border border-[var(--border)] shadow-elev1 p-6 md:p-8 rounded-2xl space-y-5">
            {/* Over Complete Alert */}
            <ToastNotification show={inn.isOverComplete}>
              {inn.isOverComplete && (
                <div className="bg-amber-500/10 border border-amber-500/30 flex items-center justify-between p-4 rounded-xl gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <AlertTriangle className="shrink-0 text-amber-500 w-6 h-6" />
                    <span className="font-bold dark:text-amber-400 leading-tight text-sm">
                      {t('score_over_complete', 'Over complete! Select new bowler.')}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={openBowlerModal}
                    className="btn-primary !bg-amber-500 hover:!bg-amber-400 !text-slate-950 !py-2 !px-4 text-sm font-black shrink-0 shadow-none"
                  >
                    {t('select_bowler', 'Select Bowler')}
                  </button>
                </div>
              )}
            </ToastNotification>

            {/* Bowler Error Notification */}
            <ToastNotification show={!!bowlerError}>
              {bowlerError && (
                <div className="bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400 p-3 rounded-xl text-caption font-bold flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <AlertTriangle className="w-4 h-4 shrink-0 text-red-500" />
                    <span>{bowlerError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setBowlerError(null)}
                    aria-label={t('dismiss', 'Dismiss')}
                    className="p-1 rounded-md text-[var(--muted-foreground)] hover:text-red-500 shrink-0 transition-transform active:scale-95"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </ToastNotification>

            {/* Extra Modifiers Strip */}
            <div className="space-y-2">
              <div className="flex items-center justify-between font-bold text-sm">
                <span>{t('score_modifiers', 'Modifiers')}</span>
                {extraFlag !== 'none' && (
                  <button
                    onClick={() => setExtraFlag('none')}
                    className="font-bold hover:underline text-red-500 text-sm transition-opacity active:opacity-70"
                  >
                    {t('score_clear_flag', 'Clear Flag')}
                  </button>
                )}
              </div>

              <div className="grid gap-3 grid-cols-5">
                {[
                  { id: 'wide', label: language === 'bn' ? t('wide') : 'Wide' },
                  { id: 'no_ball', label: language === 'bn' ? t('no_ball') : 'No Ball' },
                  { id: 'bye', label: language === 'bn' ? t('bye') : 'Byes' },
                  { id: 'leg_bye', label: language === 'bn' ? t('leg_bye') : 'Leg Byes' },
                  { id: 'wicket', label: language === 'bn' ? t('out') : 'Wicket' },
                ].map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    disabled={scoringLocked}
                    onClick={() => handleToggleExtraFlag(item.id as ExtraFlag)}
                    className={`py-2.5 sm:py-3 px-2 sm:px-3 rounded-xl text-xs sm:text-sm font-bold sm:font-extrabold min-h-[48px] sm:min-h-[52px] transition-all duration-150 border text-center select-none disabled:opacity-40 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 ${
                      extraFlag === item.id
                        ? item.id === 'wicket'
                          ? 'bg-red-600 text-white border-red-500 shadow-md shadow-red-600/30 font-black'
                          : 'bg-amber-500 text-slate-950 border-amber-400 shadow-md shadow-amber-500/30 font-black'
                        : 'bg-[var(--muted)] text-[var(--foreground)] border-[var(--border)] hover:border-emerald-500/50 hover:bg-muted/80'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Run Buttons (0 - 6) */}
            <div className="space-y-2">
              <span className="font-bold text-sm">{t('score_run_scoring', 'Run Scoring')}</span>
              <div className="grid grid-cols-3 gap-4">
                {[
                  { run: 0, label: language === 'bn' ? `0 ${t('score_dot', 'Dot')}` : '0 Dot', color: 'bg-[var(--muted)] text-[var(--foreground)] border-[var(--border)] hover:border-[var(--muted-foreground)]' },
                  { run: 1, label: language === 'bn' ? `1 ${t('score_single', 'Single')}` : '1 Single', color: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/40 hover:border-emerald-400 dark:hover:border-emerald-600' },
                  { run: 2, label: language === 'bn' ? `2 ${t('score_double', 'Double')}` : '2 Double', color: 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-200 border-emerald-300 dark:border-emerald-700/40 hover:border-emerald-500' },
                  { run: 3, label: language === 'bn' ? `3 ${t('score_three', 'Three')}` : '3 Three', color: 'bg-emerald-200 dark:bg-emerald-800/40 text-emerald-900 dark:text-emerald-100 border-emerald-400 dark:border-emerald-600/40 hover:border-emerald-600' },
                  { run: 4, label: language === 'bn' ? `4 ${t('score_four', 'FOUR')}` : '4 FOUR', color: 'bg-blue-600 hover:bg-blue-500 text-white border-blue-400/80 shadow-md shadow-blue-600/25 active:shadow-blue-500/40' },
                  { run: 6, label: language === 'bn' ? `6 ${t('score_six', 'SIX')}` : '6 SIX', color: 'bg-purple-600 hover:bg-purple-500 text-white border-purple-400/80 shadow-md shadow-purple-600/25 active:shadow-purple-500/40' },
                ].map((item) => (
                  <button
                    key={item.run}
                    type="button"
                    data-testid={`desktop-keypad-run-${item.run}`}
                    disabled={inn.isOverComplete || engine.isInningsOver || scoringLocked}
                    onClick={(e) => { triggerKeypadCelebration(e.currentTarget, item.run); handleScoreRun(item.run); }}
              onAnimationEnd={(e) => clearKeypadCelebration(e.currentTarget)}
                    className={`py-4 sm:py-5 md:py-8 rounded-xl sm:rounded-2xl text-lg sm:text-xl md:text-2xl font-black min-h-[64px] sm:min-h-[72px] transition-all duration-150 hover:scale-[1.02] active:scale-[0.94] active:brightness-110 border disabled:opacity-40 disabled:scale-100 disabled:pointer-events-none flex items-center justify-center select-none shadow-xs ${item.color}`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Wagon Wheel zone prompt — single mount at the
                modal layer (Bug Hunt 7); see the mobile tree note. */}

            {/* Quick Actions Row */}
            <div className="grid border-t border-[var(--border)] grid-cols-4 gap-3 pt-4">
              <button
                type="button"
                onClick={handleUndo}
                disabled={scoringLocked}
                className="btn-secondary !flex-col !py-3 !rounded-xl min-h-[56px] text-sm gap-1 hover:!border-amber-500/40 text-amber-500 disabled:opacity-40"
              >
                <RotateCcw className="text-amber-500 w-5 h-5" />
                <span className="font-bold">{language === 'bn' ? t('undo') : 'Undo'}</span>
              </button>

              <button
                type="button"
                onClick={handleSwapStrike}
                disabled={scoringLocked}
                className="btn-secondary !flex-col !py-3 !rounded-xl min-h-[56px] text-sm gap-1 hover:!border-emerald-500/40 text-emerald-600 dark:text-emerald-400 disabled:opacity-40"
              >
                <ArrowRightLeft className="text-emerald-600 dark:text-emerald-400 w-5 h-5" />
                <span className="font-bold">{language === 'bn' ? t('swap_strike') : 'Swap Strike'}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowRetireModal(true)}
                disabled={scoringLocked}
                className="btn-secondary !flex-col !py-3 !rounded-xl min-h-[56px] text-sm gap-1 hover:!border-red-500/40 text-red-500 disabled:opacity-40"
              >
                <UserX className="text-red-500 w-5 h-5" />
                <span className="font-bold">{language === 'bn' ? t('retire') : 'Retire'}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowPenaltyModal(true)}
                disabled={scoringLocked}
                className="btn-secondary !flex-col !py-3 !rounded-xl min-h-[56px] text-sm gap-1 hover:!border-purple-500/40 text-purple-500 disabled:opacity-40"
              >
                <Flag className="text-purple-500 w-5 h-5" />
                <span className="font-bold">{language === 'bn' ? t('penalty') : 'Penalty'}</span>
              </button>
            </div>

            {/* Bottom Action Cards (Equal Width, Balanced) */}
            <div className="grid border-t border-[var(--border)] gap-3 pt-4 grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))]">

              <button
                type="button"
                onClick={() => toggleView('matches')}
                className={`btn-secondary !py-3 !px-4 !rounded-xl text-sm md:text-base font-extrabold flex items-center justify-center gap-2 min-h-[52px] ${
                  activeView === 'matches'
                    ? '!bg-emerald-600 !text-white !border-emerald-500 shadow-elev2'
                    : 'hover:!border-blue-500/40'
                }`}
              >
                <History className="text-blue-500 w-5 h-5" />
                <span>{t('score_matches', 'Matches')}</span>
              </button>

              <button
                type="button"
                onClick={() => toggleView('advancedAnalytics')}
                className={`btn-secondary !py-3 !px-4 !rounded-xl text-sm md:text-base font-extrabold flex items-center justify-center gap-2 min-h-[52px] ${
                  activeView === 'advancedAnalytics'
                    ? '!bg-emerald-600 !text-white !border-emerald-500 shadow-elev2'
                    : 'hover:!border-purple-500/40'
                }`}
              >
                <BarChart2 className="text-purple-500 w-5 h-5" />
                <span>{t('analytics_title', 'Analytics')}</span>
              </button>

              {engine.isMatchCompleted ? (
                <button
                  type="button"
                  onClick={handleDownloadPdf}
                  disabled={isExportingPdf}
                  aria-busy={isExportingPdf}
                  className="btn-primary !py-3 !rounded-xl text-base gap-2 min-h-[52px] px-4 disabled:opacity-60"
                >
                  <FileText className="w-5 h-5" />
                  <span>{isExportingPdf ? t('summary_generating_pdf', 'Generating PDF...') : t('score_generate_pdf', 'Generate PDF')}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowMatchInfoModal(true)}
                  className="btn-secondary !py-3 !rounded-xl gap-2 min-h-[52px] px-4 text-sm md:text-base hover:!border-blue-500/40 font-extrabold text-blue-500"
                >
                  <Info className="text-blue-500 w-5 h-5" />
                  <span>{t('center_match_info', 'Match Info')}</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* RIGHT / BOTTOM: SCORECARD SUMMARY & FALL OF WICKETS */}
        <div className="space-y-5">
          {/* Batting Card */}
          <div className="bg-[var(--card)] border border-[var(--border)] shadow-elev1 p-5 md:p-6 rounded-2xl space-y-4">
            <span className="font-bold uppercase tracking-wider text-sm">
              {t('score_scorecard_overview', 'Scorecard Overview')}
            </span>

            <div className="overflow-y-auto space-y-2 max-h-56 text-sm">
              {inn.players
                .filter((p) => p.runs > 0 || p.balls > 0 || p.isDismissed)
                .map((p, i) => (
                  <div key={i} className="flex items-center justify-between border-b border-[var(--border)] last:border-none py-2">
                    <span className="font-semibold truncate max-w-[160px]">{cleanPlayerName(p.name)}</span>
                    <span className="num-font font-bold">
                      {p.runs} ({p.balls}b) {p.isDismissed ? '' : '*'}
                    </span>
                  </div>
                ))}
            </div>

            {/* Extras breakdown */}
            <div className="border-t border-[var(--border)] flex justify-between text-sm pt-3">
              <span>{t('score_extras_label', 'Extras:')}</span>
              <span className="font-bold num-font text-[var(--foreground)]">
                {inn.wideRuns + inn.nbRuns + inn.byeRuns + inn.lbRuns + inn.penaltyRuns} (w {inn.wideRuns}, nb {inn.nbRuns}, b {inn.byeRuns}, lb {inn.lbRuns})
              </span>
            </div>
          </div>

          {/* Fall of Wickets */}
          <div className="bg-[var(--card)] border border-[var(--border)] shadow-elev1 p-5 md:p-6 rounded-2xl space-y-4">
            <span className="font-bold uppercase tracking-wider text-sm">
              Fall of Wickets
            </span>

            <div className="overflow-y-auto space-y-2 max-h-48 text-sm">
              {inn.fallOfWickets.length === 0 ? (
                <p className="italic text-[var(--muted-foreground)]">{t('score_no_wickets', 'No wickets fallen')}</p>
              ) : (
                inn.fallOfWickets.map((f, i) => (
                  <div key={i} className="flex items-center justify-between border-b border-[var(--border)] last:border-none py-2">
                    <span className="text-[var(--muted-foreground)]">{f.wicket}-{f.score}</span>
                    <span className="font-medium truncate max-w-[180px]">{cleanPlayerName(f.player)} ({f.over} ov)</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
      </>
      )}
      </RevealItem>
      </RevealGroup>



      {/* ── MATCH INFO & RULES MODAL ── */}
      <UnifiedModal open={showMatchInfoModal} onClose={() => setShowMatchInfoModal(false)} ariaLabel="Match Information" className="max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-[var(--border)] pb-2">
              <div>
                <h3 className="font-extrabold text-base">{t('score_match_information', 'Match Information')}</h3>
                <p className="text-xs text-[var(--muted-foreground)]">{t('score_rules_setup', 'Rules & Setup Specifications')}</p>
              </div>
              <button
                onClick={() => setShowMatchInfoModal(false)}
                className="btn-icon"
                aria-label={t('score_close', 'Close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              {/* Live broadcast (moved here 2026-11-30 at TAIMUR's request —
                  the Go Live switch lives inside Info, at the top) */}
              <div
                className={`flex items-center gap-3 rounded-xl border p-3 ${
                  liveOn ? 'border-red-500/40 bg-red-500/10' : 'border-[var(--border)] bg-muted/60'
                }`}
              >
                <span
                  className={`h-2.5 w-2.5 shrink-0 rounded-full ${liveOn ? 'bg-red-500 shadow-[0_0_0_4px_rgba(239,68,68,0.18)]' : 'bg-slate-300 dark:bg-slate-600'}`}
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-md font-extrabold leading-tight text-[var(--foreground)]">
                    {liveOn
                      ? language === 'bn'
                        ? 'লাইভ সম্প্রচার চলছে'
                        : 'Broadcasting LIVE'
                      : language === 'bn'
                        ? 'লাইভ সম্প্রচার'
                        : 'Live broadcast'}
                  </p>
                  <p className="text-sm font-semibold leading-tight text-[var(--muted-foreground)]">
                    {liveOn
                      ? language === 'bn'
                        ? 'যে কেউ অ্যাপ থেকে এই ম্যাচটি লাইভ দেখতে পারছে'
                        : 'Anyone with the app can watch this match live'
                      : language === 'bn'
                        ? 'চালু করলে সবাই হোম স্ক্রিন থেকে ম্যাচটি লাইভ দেখতে পারবে'
                        : "Turn on to show this match live on everyone's home screen"}
                  </p>
                  {/* Publish health (Phase 1): the recorded outcome of
                      the last live write — last success time while
                      healthy, the failure + error code while not.
                      Publishing errors are swallowed in the service,
                      so this line is the scorer's only window into
                      a dead broadcast. */}
                  {liveOn && liveHealth?.state === 'ok' && liveHealth.lastSuccessAt != null && (
                    <p className="pt-1 text-sm font-bold leading-tight text-emerald-600 dark:text-emerald-400">
                      ✓ {t('score_live_last_published', 'Last published')}{' '}
                      {new Date(liveHealth.lastSuccessAt).toLocaleTimeString()}
                    </p>
                  )}
                  {liveOn && liveHealth?.state === 'failing' && (
                    <p className="pt-1 text-sm font-bold leading-tight text-red-600 dark:text-red-400">
                      ⚠ {t('score_live_publish_failing', 'Live publish is failing')}
                      {liveHealth.errorCode ? ` (${liveHealth.errorCode})` : ''}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={liveOn}
                  onClick={handleToggleLive}
                  className={`shrink-0 rounded-full px-3.5 py-2 text-base font-extrabold tracking-wide transition-all active:scale-95 ${
                    liveOn
                      ? 'bg-red-500 text-white shadow-[0_6px_16px_rgba(239,68,68,0.35)]'
                      : 'bg-[var(--primary)] text-[var(--primary-foreground)] shadow-[0_6px_16px_rgba(5,150,105,0.3)]'
                  }`}
                >
                  {liveOn ? 'ON AIR' : language === 'bn' ? 'লাইভ করুন' : 'Go Live'}
                </button>
              </div>

              {/* Umpire view entry (dead-click fix 2026-12-19): the
                  /live/[matchId]/umpire route had no inbound link.
                  Shown while broadcasting, when the published
                  document the umpire page reads actually exists. */}
              {liveOn && matchId && (
                <Link
                  href={`/live/${matchId}/umpire`}
                  className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-muted/60 p-3 transition-all active:scale-[0.99]"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-md font-extrabold leading-tight text-[var(--foreground)]">
                      {t('live_umpire_title', 'Umpire View')}
                    </span>
                    <span className="block text-sm font-semibold leading-tight text-[var(--muted-foreground)]">
                      {t('live_umpire_entry_desc', 'Balls remaining and runs needed, big and clear for the umpires')}
                    </span>
                  </span>
                  <span aria-hidden="true" className="shrink-0 font-extrabold text-emerald-600 dark:text-emerald-400">›</span>
                </Link>
              )}

              {/* Wagon Wheel capture (TAIMUR 2026-12-06): opt-in
                  per-device switch in the same first section of
                  Info — when ON, the shot-zone prompt follows every
                  scored ball and a zone tap records it instantly;
                  default OFF, persisted on this device only. */}
              <div className="flex items-center gap-3 rounded-xl border border-[var(--border)] bg-muted/60 p-3">
                <div className="min-w-0 flex-1">
                  <p className="text-md font-extrabold leading-tight text-[var(--foreground)]">
                    {t('score_wagon_wheel', 'Wagon Wheel')}
                  </p>
                  <p className="text-sm font-semibold leading-tight text-[var(--muted-foreground)]">
                    {wagonEnabled
                      ? t('score_wagon_wheel_on_desc', 'Shot direction is asked after every ball — tap the zone to record it')
                      : t('score_wagon_wheel_off_desc', 'Turn on to record which way each shot goes on the wagon wheel')}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={wagonEnabled}
                  data-testid="wagon-wheel-toggle"
                  onClick={handleToggleWagonWheel}
                  className={`shrink-0 rounded-full px-3.5 py-2 text-base font-extrabold tracking-wide transition-all active:scale-95 ${
                    wagonEnabled
                      ? 'bg-[var(--primary)] text-[var(--primary-foreground)] shadow-[0_6px_16px_rgba(5,150,105,0.3)]'
                      : 'bg-[var(--muted)] text-[var(--muted-foreground)] border border-[var(--border)]'
                  }`}
                >
                  {wagonEnabled ? 'ON' : 'OFF'}
                </button>
              </div>

              {/* Multi-scorer sharing (Phase 3.1b): owner manages
                  co-scorers + the claim here; a listed scorer sees
                  the claim status only. Renders nothing for
                  signed-out or unsynced (ownerless) records. */}
              {sharingMatch && matchId && (
                <MatchScorersPanel
                  matchId={matchId}
                  match={sharingMatch}
                  currentUid={myUid}
                  onSharingChange={applySharingChange}
                />
              )}

              {/* Teams & Format */}
              <div className="bg-muted/60 rounded-xl space-y-2 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0 text-[var(--muted-foreground)] flex items-center gap-2">
                    <TeamBadgeIcon type="home" size="xs" />
                    Host / Home Team:
                  </span>
                  <span className="font-extrabold truncate text-right">{engine.teamA}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0 text-[var(--muted-foreground)] flex items-center gap-2">
                    <TeamBadgeIcon type="away" size="xs" />
                    Visitor / Away Team:
                  </span>
                  <span className="font-extrabold truncate text-right">{engine.teamB}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0 text-[var(--muted-foreground)]">{t('score_match_format', 'Match Format:')}</span>
                  <span className="font-bold text-right">{engine.totalOvers} Overs per side</span>
                </div>
                {engine.venue && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="shrink-0 text-[var(--muted-foreground)]">{t('center_venue', 'Venue')}:</span>
                    <span className="font-bold truncate text-right">{engine.venue}</span>
                  </div>
                )}
              </div>

              {/* Toss Details */}
              <div className="bg-muted/60 rounded-xl space-y-2 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0 text-[var(--muted-foreground)]">{t('score_toss_winner', 'Toss Winner:')}</span>
                  <span className="font-extrabold dark:text-emerald-400 truncate text-right">{engine.tossWinner}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0 text-[var(--muted-foreground)]">{t('score_toss_decision', 'Toss Decision:')}</span>
                  <span className="font-bold uppercase text-right">Elected to {engine.tossDecision}</span>
                </div>
              </div>

              {/* Advanced Rules */}
              <div className="bg-muted/60 rounded-xl space-y-2 p-3">
                <span className="font-bold block text-[var(--foreground)] mb-1">{t('score_match_rules', 'Match Rules:')}</span>
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0 text-[var(--muted-foreground)]">{t('score_players_per_team', 'Players per team:')}</span>
                  <span className="font-bold">{engine.advancedSettings?.players || 11}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0 text-[var(--muted-foreground)]">{t('score_wide_penalty', 'Wide ball penalty:')}</span>
                  <span className="font-bold">{engine.advancedSettings?.wideRun ?? 1} run</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0 text-[var(--muted-foreground)]">{t('score_noball_penalty', 'No-ball penalty:')}</span>
                  <span className="font-bold">{engine.advancedSettings?.noBallRun ?? 1} run</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="shrink-0 text-[var(--muted-foreground)]">{t('score_max_overs_bowler', 'Max overs per bowler:')}</span>
                  <span className="font-bold">
                    {engine.getMaxBowlerLimit()} ov ({engine.advancedSettings?.bowlingLimitMode === 'international' ? 'International Rule' : engine.advancedSettings?.bowlingLimitMode === 'custom' ? 'Custom Rule' : 'Default Rule'})
                  </span>
                </div>
              </div>

              {/* Status */}
              <div className="bg-blue-500/10 border border-blue-500/30 flex items-center justify-between rounded-xl p-3 gap-2">
                <span className="font-semibold dark:text-blue-300 shrink-0 text-blue-700">{t('score_current_status', 'Current Status:')}</span>
                <span className="font-black uppercase dark:text-blue-300 truncate text-right">
                  {engine.isMatchCompleted ? 'Match Concluded' : `Innings ${engine.currentInningsNumber} Live`}
                </span>
              </div>

              {/* Visibility (F4-A) */}
              <div className="bg-muted/60 rounded-xl flex items-center justify-between p-3 gap-2">
                <div className="min-w-0">
                  <span className="font-bold block text-[var(--foreground)]">{t('score_match_visibility', 'Match Visibility:')}</span>
                  <span className="text-[var(--muted-foreground)]">
                    {engine.isPublic
                      ? 'Public — anyone with the link can watch live in Match Center'
                      : 'Private — only you can view this match'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleToggleMatchVisibility}
                  aria-pressed={!engine.isPublic}
                  className="btn-secondary shrink-0 text-xs !py-1.5"
                >
                  {engine.isPublic ? 'Make Private' : 'Make Public'}
                </button>
              </div>

              {/* DLS Trigger from Match Info */}
              <button
                type="button"
                onClick={() => {
                  setShowMatchInfoModal(false);
                  setShowDlsModal(true);
                }}
                className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-cyan-600/15 border border-cyan-500/30 text-cyan-600 dark:text-cyan-400 font-bold text-xs hover:bg-cyan-600/25 transition-all active:scale-[0.98] cursor-pointer"
                title={t('score_dls_calculation', 'DLS Target Calculation')}
              >
                <CloudRain className="w-4 h-4" />
                <span>{t('score_dls_calculation', 'DLS Target Calculation')}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowMatchInfoModal(false)}
              className="btn-secondary w-full text-xs"
            >
              Close
            </button>
      </UnifiedModal>

      {/* ── CENTRALIZED REUSABLE OUT MODAL ── */}
      <OutModal
        isOpen={showWicketModal}
        onClose={() => {
          setShowWicketModal(false);
          setExtraFlag('none');
        }}
        onConfirm={handleConfirmOut}
        strikerName={striker?.name}
        nonStrikerName={nonStriker?.name}
        bowlerName={currentBowler?.name}
        defaultIncomingBatter={inn.players[inn.nextPlayerIdx]?.name}
        availableSquadMembers={availableSquadMembers}
        initialRuns={pendingRunForWicket}
        initialDismissalType={dismissalType}
        isLastWicket={inn.totalWickets >= engine.maxWickets - 1}
        isFreeHit={Boolean(inn?.isFreeHit)}
        isNoBall={extraFlag === 'no_ball'}
        isWide={extraFlag === 'wide'}
      />

      {/* ── WAGON WHEEL ZONE PROMPT (single mount, Bug Hunt 7) ──
          A popup over the scoreboard (TAIMUR 2026-12-07); the ball
          is already scored, so it never blocks scoring. It yields
          to the flows that must come first — the batter selector,
          the innings-transition modal and the wicket modal: while
          any of them is open the prompt stays hidden and appears
          when the flow completes (pre-fix it stacked z-80 on top
          of them while their focus trap ran in the hidden layer).
          The label counts LEGAL deliveries (legalBallIndex). */}
      {zonePrompt && !showPlayerSelectModal && !showInningsTransitionModal && !showWicketModal && (
        <ShotZonePicker
          key={`zone-${zonePrompt.inningsNumber}-${zonePrompt.ballIndex}`}
          runs={zonePrompt.runs}
          ballIndex={zonePrompt.legalBallIndex}
          strikerName={zonePrompt.strikerName}
          leftHanded={zonePrompt.leftHanded}
          onPick={handleZonePickStable}
          onSkip={handleZoneSkipStable}
          t={t}
        />
      )}

      {/* ── UNIFIED SQUAD PLAYER SELECTION MODAL (BATTER & BOWLER) ── */}
      <PlayerSelectionModal
        isOpen={showPlayerSelectModal}
        onClose={handlePlayerSelectClose}
        type={playerSelectType}
        title={playerSelectTitle}
        teamName={
          inn2PickTarget
            ? playerSelectType === 'batter'
              ? engine.firstInnings.bowlingTeam
              : engine.firstInnings.team
            : playerSelectType === 'batter'
              ? inn.team
              : inn.bowlingTeam
        }
        squadMembers={
          inn2PickTarget
            ? playerSelectType === 'batter'
              ? inn2BattingSquad
              : inn2FieldingSquad
            : playerSelectType === 'batter'
              ? Array.from(
                  new Set([
                    ...battingSquad,
                    ...inn.players
                      .map((p) => cleanPlayerName(p.name))
                      .filter((n) => n && n !== 'Select Player' && !n.startsWith('Batter ')),
                  ])
                )
              : Array.from(
                  new Set([
                    ...bowlingSquad,
                    ...inn.bowlers.map((b) => cleanPlayerName(b.name)).filter(Boolean),
                  ])
                )
        }
        currentSelectedName={
          inn2PickTarget
            ? inn2PickTarget === 'striker'
              ? inn2Striker
              : inn2PickTarget === 'nonStriker'
                ? inn2NonStriker
                : inn2Bowler
            : playerSelectType === 'batter'
              ? batterSlotTarget === 'striker'
                ? striker?.name
                : nonStriker?.name
              : currentBowler?.name
        }
        ineligiblePlayers={
          inn2PickTarget
            ? inn2Ineligible
            : playerSelectType === 'batter'
              ? ineligibleBatters
              : ineligibleBowlers
        }
        bowlerFiguresMap={inn2PickTarget ? {} : bowlerFiguresMap}
        onSelectPlayer={inn2PickTarget ? handleInn2Pick : handleSelectSquadPlayer}
        maxOversLimit={engine.getMaxBowlerLimit()}
        liveStrip={
          !inn2PickTarget && playerSelectType === 'bowler'
            ? {
                // No percentage suffix: the strip's progress bar already
                // carries it, and the long text truncated on phones
                // ("OVER 5.0 / 1…", field report 2026-11-10).
                overText: `${t('sb_over', 'OVER')} ${Math.floor(inn.totalBalls / 6)}.${inn.totalBalls % 6} / ${engine.totalOvers} ${t('mp_ov', 'Ov')}`,
                pct: Math.min(100, Math.max(0, (inn.totalBalls / Math.max(1, engine.totalOvers * 6)) * 100)),
                scoreText: `${inn.team} ${inn.totalRuns}/${inn.totalWickets}`,
              }
            : undefined
        }
      />

      {/* ── BOWLER LONG-PRESS MENU (2026-12-21) ── */}
      <UnifiedModal open={showBowlerMenu} onClose={() => setShowBowlerMenu(false)} ariaLabel={t('score_bowler_options', 'Bowler Options')} className="max-w-md p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-extrabold text-lg">{t('score_bowler_options', 'Bowler Options')}</h3>
            <p className="text-xs text-[var(--muted-foreground)]">{cleanPlayerName(currentBowler?.name ?? '')}</p>
          </div>
          <button type="button" onClick={() => setShowBowlerMenu(false)} className="btn-icon" aria-label={t('score_close', 'Close')}>
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="space-y-2">
          <button
            type="button"
            disabled={inn.thisOverLog.length > 0}
            onClick={() => {
              setShowBowlerMenu(false);
              setBowlerChangeMode('change');
              setPlayerSelectType('bowler');
              setPlayerSelectTitle(t('select_bowler', 'Select Bowler'));
              setShowPlayerSelectModal(true);
            }}
            className="btn-secondary w-full justify-start text-left px-4 py-3 disabled:opacity-40"
          >
            <span>
              <span className="block font-bold text-sm">{t('score_bowler_change', 'Change Bowler')}</span>
              <span className="block text-xs text-[var(--muted-foreground)]">
                {inn.thisOverLog.length > 0
                  ? t('score_bowler_change_blocked', 'Balls already bowled in this over — use Retired Hurt.')
                  : t('score_bowler_change_desc', 'Wrong bowler selected? Pick again — no ball bowled yet.')}
              </span>
            </span>
          </button>
          <button
            type="button"
            disabled={inn.thisOverLog.length === 0 || inn.isOverComplete}
            onClick={() => {
              setShowBowlerMenu(false);
              setBowlerChangeMode('retired-hurt');
              setPlayerSelectType('bowler');
              setPlayerSelectTitle(t('score_bowler_replacement', 'Select Replacement Bowler'));
              setShowPlayerSelectModal(true);
            }}
            className="btn-secondary w-full justify-start text-left px-4 py-3 disabled:opacity-40"
          >
            <span>
              <span className="block font-bold text-sm text-red-600 dark:text-red-400">{t('score_bowler_retired_hurt', 'Retired Hurt')}</span>
              <span className="block text-xs text-[var(--muted-foreground)]">
                {inn.thisOverLog.length === 0 || inn.isOverComplete
                  ? t('score_bowler_retired_blocked', 'Only mid-over, after at least one ball.')
                  : t('score_bowler_retired_desc', 'Injured mid-over — a replacement completes the over.')}
              </span>
            </span>
          </button>
          <button type="button" onClick={() => setShowBowlerMenu(false)} className="btn-secondary w-full py-3 text-sm font-semibold">
            {t('score_cancel', 'Cancel')}
          </button>
        </div>
      </UnifiedModal>

      {/* ── RETIRE BATTER MODAL ── */}
      <UnifiedModal open={showRetireModal} onClose={() => setShowRetireModal(false)} ariaLabel="Retire Batter" className="max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-extrabold text-lg">{t('score_retire_batter', 'Retire Batter')}</h3>
                <p className="text-xs text-[var(--muted-foreground)]">{t('score_retire_desc', 'Record player retirement status')}</p>
              </div>
              <button
                onClick={() => setShowRetireModal(false)}
                className="btn-icon"
                aria-label={t('score_close', 'Close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))] gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowRetireModal(false);
                    setDismissalType('Retired Out');
                    setShowWicketModal(true);
                  }}
                  className="btn-danger w-full text-xs py-3 justify-center"
                >
                  Record Retire Out (Wicket)
                </button>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleRetirePlayer(true, 'Retire Hurt')}
                    className="btn-secondary !text-amber-500 hover:!border-amber-500/40 flex-1 flex items-center justify-center rounded-xl text-xs min-h-btn p-3 font-bold"
                  >
                    Striker: Retire Hurt
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRetirePlayer(false, 'Retire Hurt')}
                    className="btn-secondary !text-amber-500 hover:!border-amber-500/40 flex-1 flex items-center justify-center rounded-xl text-xs min-h-btn p-3 font-bold"
                  >
                    Non-Striker: Retire Hurt
                  </button>
                </div>
              </div>
            </div>
      </UnifiedModal>

      {/* ── PENALTY RUNS MODAL ── */}
      <UnifiedModal open={showPenaltyModal} onClose={() => setShowPenaltyModal(false)} ariaLabel="Award Penalty Runs" className="max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-extrabold text-lg">{t('score_penalty_title', 'Award Penalty Runs')}</h3>
                <p className="text-xs text-[var(--muted-foreground)]">{t('score_penalty_desc', 'Apply disciplinary run adjustments')}</p>
              </div>
              <button
                onClick={() => setShowPenaltyModal(false)}
                className="btn-icon"
                aria-label={t('score_close', 'Close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-sm">
              <div className="space-y-1">
                <label className="font-semibold text-xs text-[var(--foreground)]">{t('score_penalty_runs', 'Penalty Runs')}</label>
                <NumericInput
                  min={0}
                  max={20}
                  allowZero
                  fallback={5}
                  value={penaltyRuns}
                  onChange={(val) => setPenaltyRuns(val)}
                  className="input-field w-full text-center font-black text-lg py-2.5 shadow-inset focus:shadow-elev1"
                />
                {!isPenaltyRunsValid && (
                  <p className="text-caption text-amber-600 dark:text-amber-400">
                    Enter a number of runs (0 or more) to award.
                  </p>
                )}
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-xs text-[var(--foreground)]">{t('score_award_to', 'Award To')}</label>
                <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))] gap-2">
                  <button
                    type="button"
                    onClick={() => setAwardedToBatting(true)}
                    className={`px-3 py-2.5 rounded-xl border text-xs font-bold min-h-btn flex items-center justify-center text-center transition-all active:scale-[0.98] ${
                      awardedToBatting
                        ? 'bg-purple-600 text-white border-purple-500 shadow-elev2 font-black'
                        : 'bg-[var(--muted)] border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:border-purple-500/30'
                    }`}
                  >
                    Batting Team (+{penaltyRuns}P)
                  </button>
                  <button
                    type="button"
                    onClick={() => setAwardedToBatting(false)}
                    className={`px-3 py-2.5 rounded-xl border text-xs font-bold min-h-btn flex items-center justify-center text-center transition-all active:scale-[0.98] ${
                      !awardedToBatting
                        ? 'bg-purple-600 text-white border-purple-500 shadow-elev2 font-black'
                        : 'bg-[var(--muted)] border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:border-purple-500/30'
                    }`}
                  >
                    Bowling Team (-{penaltyRuns}P)
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <label className="font-semibold text-xs text-[var(--foreground)]">{t('score_reason_note', 'Reason Note')}</label>
                <input
                  type="text"
                  value={penaltyReason}
                  onChange={(e) => setPenaltyReason(e.target.value)}
                  className="input-field w-full text-sm shadow-inset focus:shadow-elev1"
                  placeholder={t('score_reason_placeholder', 'Reason for penalty')}
                />
              </div>
            </div>

            <button
              type="button"
              onClick={handleAwardPenalty}
              disabled={!isPenaltyRunsValid}
              className="btn-primary !bg-purple-600 hover:!bg-purple-500 font-bold shadow-md shadow-purple-600/30 rounded-xl text-sm w-full py-3 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Confirm Penalty
            </button>
      </UnifiedModal>

      {/* ── INNINGS 1 COMPLETION / CHASE SETUP MODAL ── */}
      <UnifiedModal open={showInningsTransitionModal} onClose={() => setShowInningsTransitionModal(false)} ariaLabel="First innings completed" dismissOnBackdrop={false} className="max-w-md p-6 space-y-4 text-center">
            <div className="flex items-center justify-center">
              <div className="bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center shadow-lg rounded-2xl w-20 h-20 p-2">
                <RevealImg index={0}
                  src="/assets/illustrations/chase_batsman.png"
                  alt=""
                  aria-hidden="true"
                  className="object-contain drop-shadow w-full h-full"
                />
              </div>
            </div>

            <div>
              <h3 className="font-black tracking-tight text-2xl">{t('score_first_innings_done', '1st Innings Completed!')}</h3>
              <p className="text-sm mt-1">
                {engine.firstInnings.team} scored <b>{engine.firstInnings.totalRuns} - {engine.firstInnings.totalWickets}</b> in {engine.firstInnings.oversString} overs.
              </p>
              <div className="bg-[var(--muted)] border border-[var(--border)] rounded-xl mt-3 p-3">
                <span className="font-bold uppercase text-xs">Target for {engine.firstInnings.bowlingTeam}</span>
                <div className="font-black num-font text-3xl mt-0.5 text-emerald-600 dark:text-emerald-400">
                  {engine.firstInnings.totalRuns + 1} runs
                </div>
              </div>
            </div>

            <div className="text-left space-y-3">
              <span className="font-bold uppercase text-xs">{t('score_second_innings_opening', '2nd Innings Opening Players')}</span>
              <button
                type="button"
                onClick={() => openInn2Picker('striker')}
                className="input-field w-full font-bold shadow-inset focus:shadow-elev1 text-left flex items-center justify-between gap-2 transition-all active:scale-[0.99]"
                aria-label={t('score_second_striker', '2nd Innings Striker')}
              >
                <span className={inn2Striker ? undefined : 'text-[var(--muted-foreground)]'}>
                  {inn2Striker || t('score_second_striker', '2nd Innings Striker')}
                </span>
                <ChevronDown className="w-4 h-4 shrink-0 text-[var(--muted-foreground)]" />
              </button>
              <div className="flex gap-2" role="group" aria-label={t('score_striker_hand', 'Striker batting hand')}>
                {(['Right-hand Batsman', 'Left-hand Batsman'] as const).map((hand) => (
                  <button
                    key={hand}
                    type="button"
                    onClick={() => setInn2StrikerHand(hand)}
                    aria-pressed={inn2StrikerHand === hand}
                    className={`flex-1 py-2 rounded-lg text-xs font-extrabold border transition-all active:scale-[0.98] ${inn2StrikerHand === hand ? 'bg-emerald-600 text-white border-emerald-500' : 'bg-[var(--muted)] text-[var(--muted-foreground)] border-[var(--border)]'}`}
                  >
                    {hand === 'Right-hand Batsman' ? 'RHB · Right-hand' : 'LHB · Left-hand'}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => openInn2Picker('nonStriker')}
                className="input-field w-full font-bold shadow-inset focus:shadow-elev1 text-left flex items-center justify-between gap-2 transition-all active:scale-[0.99]"
                aria-label={t('score_second_non_striker', '2nd Innings Non-Striker')}
              >
                <span className={inn2NonStriker ? undefined : 'text-[var(--muted-foreground)]'}>
                  {inn2NonStriker || t('score_second_non_striker', '2nd Innings Non-Striker')}
                </span>
                <ChevronDown className="w-4 h-4 shrink-0 text-[var(--muted-foreground)]" />
              </button>
              <div className="flex gap-2" role="group" aria-label={t('score_nonstriker_hand', 'Non-striker batting hand')}>
                {(['Right-hand Batsman', 'Left-hand Batsman'] as const).map((hand) => (
                  <button
                    key={hand}
                    type="button"
                    onClick={() => setInn2NonStrikerHand(hand)}
                    aria-pressed={inn2NonStrikerHand === hand}
                    className={`flex-1 py-2 rounded-lg text-xs font-extrabold border transition-all active:scale-[0.98] ${inn2NonStrikerHand === hand ? 'bg-emerald-600 text-white border-emerald-500' : 'bg-[var(--muted)] text-[var(--muted-foreground)] border-[var(--border)]'}`}
                  >
                    {hand === 'Right-hand Batsman' ? 'RHB · Right-hand' : 'LHB · Left-hand'}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => openInn2Picker('bowler')}
                className="input-field w-full font-bold shadow-inset focus:shadow-elev1 text-left flex items-center justify-between gap-2 transition-all active:scale-[0.99]"
                aria-label={t('score_opening_bowler', 'Opening Bowler')}
              >
                <span className={inn2Bowler ? undefined : 'text-[var(--muted-foreground)]'}>
                  {inn2Bowler || t('score_opening_bowler', 'Opening Bowler')}
                </span>
                <ChevronDown className="w-4 h-4 shrink-0 text-[var(--muted-foreground)]" />
              </button>
            </div>

            <button
              type="button"
              onClick={handleStartSecondInnings}
              className="btn-primary font-extrabold shadow-elev2 py-3.5 rounded-xl text-base w-full"
            >
              Start 2nd Innings Chase
            </button>
      </UnifiedModal>

      {/*  BATSMAN & BOWLER FULL PROFILE MODALS  */}
      <BatsmanProfileModal
        player={selectedBatsman?.player || null}
        isOpen={!!selectedBatsman}
        onClose={() => setSelectedBatsman(null)}
        isStriker={selectedBatsman?.isStriker}
        isNonStriker={selectedBatsman?.isNonStriker}
        battingPosition={selectedBatsman?.battingPosition}
        partnerships={selectedBatsman?.partnerships ?? inn.pastPartnerships}
        fallOfWickets={selectedBatsman?.fallOfWickets ?? inn.fallOfWickets}
        bowlerNamesById={bowlerNamesById([engine.firstInnings, engine.secondInnings])}
        onRenamePlayer={handleRenamePlayer}
        matchContext={`${engine.teamA} vs ${engine.teamB}`}
      />

      <BowlerProfileModal
        bowler={activeBowler}
        isOpen={!!selectedBowler}
        onClose={() => setSelectedBowler(null)}
        isCurrentlyBowling={bowlerIsCurrentlyBowling}
        ongoingOverLog={bowlerOngoingOverLog}
        ongoingMatchOver={bowlerOngoingMatchOver}
        fallOfWickets={bowlerFallOfWickets}
        advancedSettings={engine.advancedSettings}
        onRenamePlayer={handleRenamePlayer}
        matchContext={`${engine.teamA} vs ${engine.teamB}`}
      />

      <HistoricalBallEditModal
        isOpen={!!editingBallInfo}
        onClose={() => setEditingBallInfo(null)}
        ballEvent={editingBallInfo?.ballEvent ?? null}
        ballIndex={editingBallInfo?.ballIndex ?? 0}
        inningsNumber={editingBallInfo?.inningsNumber ?? 1}
        onSave={handleSaveBallEdit}
      />

      {showDlsModal && engine && (
        <DlsModal
          isOpen={showDlsModal}
          onClose={() => setShowDlsModal(false)}
          originalOvers={engine.advancedSettings?.originalTotalOvers || engine.totalOvers}
          team1Score={engine.firstInnings?.totalRuns ?? engine.currentInnings?.totalRuns ?? 0}
          currentOversBowled={engine.currentInnings ? DlsEngine.ballsToOversNotation(engine.currentInnings.totalBalls) : 0}
          currentWicketsLost={engine.currentInnings?.totalWickets ?? 0}
          currentRuns={engine.currentInnings?.totalRuns ?? 0}
          isDlsApplied={isDlsApplied}
          currentTotalOvers={engine.totalOvers}
          appliedTarget={engine.advancedSettings?.dlsRevisedTarget}
          appliedOvers={engine.advancedSettings?.dlsRevisedOvers}
          onApplyTarget={handleApplyDlsTarget}
          onResetDls={handleResetDls}
          onConcludeDls={handleConcludeDlsMatch}
        />
      )}

      <ToastNotification show={!!toastMessage} className="fixed bottom-6 right-6 z-50">
        <div className="bg-emerald-600 text-white font-bold text-xs py-2.5 px-4 rounded-xl shadow-2xl flex items-center gap-2">
          <span>{toastMessage}</span>
          <button
            type="button"
            onClick={() => setToastMessage(null)}
            className="ml-1 text-white/80 hover:text-white"
            aria-label={t('score_close_notification', 'Close notification')}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </ToastNotification>
    </>
  );
}


