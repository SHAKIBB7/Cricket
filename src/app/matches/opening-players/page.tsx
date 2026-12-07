'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { Play, Clock, MapPin } from 'lucide-react';
import { EventSourcedMatchEngine } from '@/domain/cricket/match-engine/EventSourcedMatchEngine';
import { MatchRepository } from '@/infrastructure/storage/MatchRepository';
import { normalizeSquadPlayers, teamPlayerNames, type TeamPlayer } from '@/domain/teams/playerIdentity';
import { playerNameKey } from '@/domain/cricket/formatters';
import { FeatureHubRepository } from '@/infrastructure/storage/FeatureHubRepository';
import { TeamBadgeIcon } from '@/components/common/TeamBadgeIcon';
import { BackButton } from '@/components/navigation';
import { RevealImg } from '@/components/motion/MediaReveal';
import { preloadImages } from '@/lib/preload-images';
import { CompactDropdown } from '@/components/common/CompactDropdown';
import { Skeleton } from '@/components/common/Skeleton';
import { useLanguage } from '@/context/LanguageContext';

/**
 * Phase 1 (Player ID): the stable id for a picked name, but ONLY when
 * the squad entries make it unambiguous — exactly one distinct
 * non-empty id among the entries carrying that name. The pickers on
 * this page are name-valued (the dropdown doubles as a free-text
 * input), so two same-named entries with different ids cannot be
 * told apart at selection time; those resolve to '' here and the
 * engine keeps its legacy name lookup rather than stamping a
 * guessed id. (The quick-pick chips below are per-entry and DO
 * carry the exact entry's id.)
 */
function uniqueSquadPlayerId(players: TeamPlayer[], name: string): string {
  const key = playerNameKey(name);
  if (!key) return '';
  const ids = new Set<string>();
  for (const p of players) {
    if (p.id && playerNameKey(p.name) === key) ids.add(p.id);
  }
  return ids.size === 1 ? Array.from(ids)[0] : '';
}

export default function OpeningPlayersPage() {
  preloadImages('/assets/illustrations/strike_batsman.png', '/assets/illustrations/non_strike_batsman.png', '/assets/illustrations/opening_bowler.png');
  const router = useRouter();
  const { language, t } = useLanguage();

  const [setup, setSetup] = useState<any>(null);
  const [striker, setStriker] = useState('');
  const [strikerHand, setStrikerHand] = useState<'Right-hand Batsman' | 'Left-hand Batsman'>('Right-hand Batsman');
  const [nonStriker, setNonStriker] = useState('');
  const [nonStrikerHand, setNonStrikerHand] = useState<'Right-hand Batsman' | 'Left-hand Batsman'>('Right-hand Batsman');
  const [bowler, setBowler] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [battingTeamSquad, setBattingTeamSquad] = useState<string[]>([]);
  const [bowlingTeamSquad, setBowlingTeamSquad] = useState<string[]>([]);

  // Phase 1 (Player ID): the squad ENTRIES behind the name lists
  // above, plus the stable ids of the current selections. '' means
  // unknown (guest / ambiguous duplicate) — then nothing is passed
  // to the engine and behaviour is exactly as before.
  const [battingTeamPlayers, setBattingTeamPlayers] = useState<TeamPlayer[]>([]);
  const [bowlingTeamPlayers, setBowlingTeamPlayers] = useState<TeamPlayer[]>([]);
  const [strikerId, setStrikerId] = useState('');
  const [nonStrikerId, setNonStrikerId] = useState('');
  const [bowlerId, setBowlerId] = useState('');

  const handOptions = [
    { value: 'Right-hand Batsman', label: 'RHB', badge: 'RHB' },
    { value: 'Left-hand Batsman', label: 'LHB', badge: 'LHB' },
  ];

  const strikerOptions = useMemo(
    () =>
      battingTeamSquad.map((name) => ({
        value: name,
        label: name,
        badge: playerNameKey(name) === playerNameKey(nonStriker) ? 'Non-Striker' : undefined,
        disabled: playerNameKey(name) === playerNameKey(nonStriker),
      })),
    [battingTeamSquad, nonStriker]
  );

  const nonStrikerOptions = useMemo(
    () =>
      battingTeamSquad.map((name) => ({
        value: name,
        label: name,
        badge: playerNameKey(name) === playerNameKey(striker) ? 'Striker' : undefined,
        disabled: playerNameKey(name) === playerNameKey(striker),
      })),
    [battingTeamSquad, striker]
  );

  const bowlerOptions = useMemo(
    () =>
      bowlingTeamSquad.map((name) => ({
        value: name,
        label: name,
      })),
    [bowlingTeamSquad]
  );

  useEffect(() => {
    const raw = sessionStorage.getItem('pending_match_setup');
    if (!raw) {
      router.push('/matches/new');
      return;
    }

    try {
      const data = JSON.parse(raw);
      setSetup(data);

      // Determine batting & bowling teams
      let batTeam = data.teamA;
      let bowlTeam = data.teamB;
      if (data.tossWinner === data.teamA) {
        if (data.tossDecision === 'Bowling') {
          batTeam = data.teamB;
          bowlTeam = data.teamA;
        }
      } else {
        if (data.tossDecision === 'Batting') {
          batTeam = data.teamB;
          bowlTeam = data.teamA;
        }
      }

      // Check for saved squads
      FeatureHubRepository.loadTeams().then((teams) => {
        const foundBatTeam = teams.find((t) => t.name.toLowerCase() === batTeam.toLowerCase());
        const foundBowlTeam = teams.find((t) => t.name.toLowerCase() === bowlTeam.toLowerCase());

        if (foundBatTeam && foundBatTeam.players.length >= 2) {
          // F9-β2: saved squads are TeamPlayer[] — project to names
          // until β3 threads ids into matches.
          const batNames = teamPlayerNames(foundBatTeam.players);
          setBattingTeamSquad(batNames);
          // Phase 1: keep the entries too (same order as the name
          // projection — both skip empty names). The defaults are
          // specific entries, so their ids are known exactly.
          const batPlayers = normalizeSquadPlayers(foundBatTeam.players);
          setBattingTeamPlayers(batPlayers);
          setStriker(batNames[0] || '');
          setStrikerId(batPlayers[0]?.id || '');
          setNonStriker(batNames[1] || '');
          setNonStrikerId(batPlayers[1]?.id || '');
        } else {
          setStriker('');
          setNonStriker('');
        }

        if (foundBowlTeam && foundBowlTeam.players.length >= 1) {
          const bowlNames = teamPlayerNames(foundBowlTeam.players);
          setBowlingTeamSquad(bowlNames);
          const bowlPlayers = normalizeSquadPlayers(foundBowlTeam.players);
          setBowlingTeamPlayers(bowlPlayers);
          setBowler(bowlNames[0] || '');
          setBowlerId(bowlPlayers[0]?.id || '');
        } else {
          setBowler('');
        }
      });
    } catch {
      router.push('/matches/new');
    }
  }, [router]);

  // Enterprise fix (2026-11-12): was `return null` — a blank
  // page inside the slide transition while the setup read is in
  // flight. Render a skeleton in the page's own layout shell
  // instead (a failed read still bounces to /matches/new above).
  if (!setup) {
    return (
      <div className="w-full max-w-5xl xl:max-w-6xl mx-auto flex flex-col gap-4 short:gap-3 pb-safe pb-8" role="status" aria-label={t('loading', 'Loading')}>
        <Skeleton className="h-10 w-full rounded-xl" />
        <Skeleton className="h-48 w-full rounded-2xl" />
        <Skeleton className="h-48 w-full rounded-2xl" />
        <Skeleton className="h-14 w-full rounded-full" />
      </div>
    );
  }

  // Determine batting & bowling teams
  let battingTeam = setup.teamA;
  let bowlingTeam = setup.teamB;
  if (!setup.isChaseMode) {
    if (setup.tossWinner === setup.teamA) {
      if (setup.tossDecision === 'Bowling') {
        battingTeam = setup.teamB;
        bowlingTeam = setup.teamA;
      }
    } else {
      if (setup.tossDecision === 'Batting') {
        battingTeam = setup.teamB;
        bowlingTeam = setup.teamA;
      }
    }
  }

  const handleStartMatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const cleanStriker = striker.trim();
    const cleanNonStriker = nonStriker.trim();
    const cleanBowler = bowler.trim();

    if (!cleanStriker) {
      setErrorMessage(t('opening_err_striker', 'Please enter or select a Striker batsman.'));
      return;
    }
    if (!cleanNonStriker) {
      setErrorMessage(t('opening_err_non_striker', 'Please enter or select a Non-Striker batsman.'));
      return;
    }
    if (!cleanBowler) {
      setErrorMessage(t('opening_err_bowler', 'Please enter or select an Opening bowler.'));
      return;
    }
    if (cleanStriker.toLowerCase() === cleanNonStriker.toLowerCase()) {
      setErrorMessage(t('opening_err_same_player', 'Striker and Non-Striker must be two different players.'));
      return;
    }

    setIsSubmitting(true);

    try {
      // F9-β3: resolve squads to TeamPlayer[] with REAL saved-team ids.
      // Object entries keep their ids; legacy name lists re-attach ids
      // by name match against the saved team; unmatched names stay
      // id-less (guests never gain invented identities).
      const allTeams = await FeatureHubRepository.loadTeams().catch(() => []);
      const resolveSquad = (raw: unknown, teamName: string) => {
        const saved = allTeams.find(
          (t) => t.name.trim().toLowerCase() === (teamName || '').trim().toLowerCase()
        );
        const savedIdByName = new Map(
          (saved?.players || []).map((p) => [playerNameKey(p.name), p.id] as const)
        );
        return normalizeSquadPlayers(raw).map((p) =>
          p.id ? p : { ...p, id: savedIdByName.get(playerNameKey(p.name)) || '' }
        );
      };
      const mergedAdvancedSettings = {
        ...setup.advancedSettings,
        teamASquad: resolveSquad(
          setup.teamASquad || setup.advancedSettings?.teamASquad,
          setup.teamA
        ),
        teamBSquad: resolveSquad(
          setup.teamBSquad || setup.advancedSettings?.teamBSquad,
          setup.teamB
        ),
      };

      const engine = setup.isChaseMode && setup.targetScore
        ? EventSourcedMatchEngine.createChaseMatch({
            chasingTeam: battingTeam,
            defendingTeam: bowlingTeam,
            targetScore: Number(setup.targetScore),
            totalOvers: setup.overs,
            strikerName: cleanStriker,
            nonStrikerName: cleanNonStriker,
            bowlerName: cleanBowler,
            // Phase 1 (Player ID): the selected entries' stable ids
            // when known (createChaseMatch forwards them into the
            // INNINGS_STARTED payload). Absent = legacy name lookup.
            ...(strikerId ? { strikerPlayerId: strikerId } : {}),
            ...(nonStrikerId ? { nonStrikerPlayerId: nonStrikerId } : {}),
            ...(bowlerId ? { bowlerPlayerId: bowlerId } : {}),
            strikerHand,
            nonStrikerHand,
            venue: setup.venue,
            isPublic: setup.isPublic,
            groundId: setup.groundId,
            location: setup.location,
            advancedSettings: mergedAdvancedSettings,
          })
        : new EventSourcedMatchEngine({
            teamA: setup.teamA,
            teamB: setup.teamB,
            tossWinner: setup.tossWinner,
            tossDecision: setup.tossDecision,
            totalOvers: setup.overs,
            advancedSettings: mergedAdvancedSettings,
            strikerName: cleanStriker,
            nonStrikerName: cleanNonStriker,
            bowlerName: cleanBowler,
            // Phase 1 (Player ID): the selected entries' stable ids
            // when known (the constructor forwards them into the
            // innings-1 opener records and the MATCH_CREATED
            // payload). Absent = legacy name lookup.
            ...(strikerId ? { strikerPlayerId: strikerId } : {}),
            ...(nonStrikerId ? { nonStrikerPlayerId: nonStrikerId } : {}),
            ...(bowlerId ? { bowlerPlayerId: bowlerId } : {}),
            strikerHand,
            nonStrikerHand,
            venue: setup.venue,
            isPublic: setup.isPublic,
            groundId: setup.groundId,
            location: setup.location,
          });

      // Batting hands travel inside the engine config (and the
      // MATCH_CREATED / INNINGS_STARTED event payloads), so event
      // replay — ball edits, undo-after-refresh — restores them
      // instead of resetting both openers to Right-hand. The old
      // post-construction mutation never reached the event log.

      const scorecard = engine.toScorecard();
      await MatchRepository.saveMatchWithEvents(scorecard, engine.events, 0);

      sessionStorage.removeItem('pending_match_setup');
      router.push(`/matches/score/${engine.id}`);
    } catch (err: any) {
      console.error('Failed to start match:', err);
      setErrorMessage(err?.message || t('opening_err_start_failed', 'Failed to start match. Please try again.'));
      setIsSubmitting(false);
    }
  };

  return (
    <div className="w-full max-w-5xl xl:max-w-6xl mx-auto flex flex-col gap-4 short:gap-3 pb-safe pb-8">
      {/* ── COMPACT INLINE iOS HEADER ── */}
      <div className="flex items-center justify-between gap-3 min-w-0 py-1 border-b border-border/70 pb-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <BackButton
            fallbackUrl="/matches/new"
            showLabel={false}
            title={t('opening_back_setup', 'Back to Match Setup')}
            size="sm"
          />
          <div className="min-w-0">
            <h1 className="font-extrabold text-base sm:text-lg tracking-tight text-[var(--foreground)] truncate leading-tight">
              {language === 'bn' ? t('select_opening_players') : 'Opening Players'}
            </h1>
            <p className="text-sm text-[var(--muted-foreground)] truncate hidden sm:block">
              {language === 'bn' ? '১ম ইনিংসের উদ্বোধনী ব্যাটসম্যান ও বোলার নির্বাচন করুন' : 'Select opening batters and bowler for Innings 1'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 text-caption font-semibold bg-[var(--card)] border border-[var(--border)] px-3 py-1.5 rounded-xl shadow-2xs">
          <span className="flex items-center gap-1.5 text-[var(--muted-foreground)]">
            <Clock className="w-3.5 h-3.5 text-emerald-600" /> {setup.overs} Ov
          </span>
          {setup.venue && (
            <>
              <span className="opacity-40">•</span>
              <span className="hidden sm:flex items-center gap-1 text-[var(--muted-foreground)] truncate max-w-[140px]">
                <MapPin className="w-3.5 h-3.5 text-blue-600" /> {setup.venue}
              </span>
            </>
          )}
        </div>
      </div>

      {/* ── RESPONSIVE 2-COLUMN LAYOUT FORM ── */}
      <form onSubmit={handleStartMatch} className="grid grid-cols-1 lg:grid-cols-2 gap-4 lg:gap-5 items-start">
        {/* LEFT COLUMN: BATTING TEAM (STRIKER & NON-STRIKER) */}
        <div className="floating-card p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between border-b border-[var(--border)] pb-2.5 gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <TeamBadgeIcon type={battingTeam === setup.teamA ? 'home' : 'away'} size="sm" showLabel />
              <span className="font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400 truncate text-caption">
                {language === 'bn' ? t('batting') : 'Batting'}: {battingTeam}
              </span>
            </div>
            <span className={`text-caption font-extrabold shrink-0 ${setup.isChaseMode ? 'text-amber-500' : 'text-[var(--muted-foreground)]'}`}>
              {setup.isChaseMode ? `${language === 'bn' ? t('second_innings') : '2nd Innings'} • ${language === 'bn' ? t('target') : 'Target'}: ${setup.targetScore}` : (language === 'bn' ? t('first_innings') : '1st Innings')}
            </span>
          </div>

          {/* Striker */}
          <div className="bg-emerald-500/5 border border-emerald-500/20 p-2.5 sm:p-3 rounded-xl space-y-2">
            <div className="flex items-center gap-3">
              <RevealImg index={0}
                src="/assets/illustrations/strike_batsman.png"
                alt=""
                aria-hidden="true"
                className="w-10 h-10 object-contain shrink-0 drop-shadow"
              />
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between text-caption mb-1">
                  <span className="font-bold text-body-small">{language === 'bn' ? t('striker_batsman') : 'Striker Batsman'}</span>
                  <span className="bg-emerald-500/20 font-extrabold text-xs text-emerald-600 dark:text-emerald-400 py-0.5 rounded-full px-2">
                    {language === 'bn' ? t('takes_strike') : 'Takes Strike'}
                  </span>
                </div>
                <div className="flex gap-2 items-center">
                  <div className="flex-1 min-w-0">
                    <CompactDropdown
                      value={striker}
                      options={strikerOptions}
                      onChange={(val) => {
                        const v = String(val);
                        setStriker(v);
                        setStrikerId(uniqueSquadPlayerId(battingTeamPlayers, v));
                      }}
                      allowCustomInput
                      required
                      placeholder={language === 'bn' ? 'স্ট্রাইকার ব্যাটারের নাম' : 'Striker batter name'}
                      inputPlaceholder={language === 'bn' ? 'স্ট্রাইকার ব্যাটারের নাম' : 'Striker batter name'}
                      size="sm"
                      emptyMessage={language === 'bn' ? 'নাম লিখুন বা স্কোয়াড থেকে বেছে নিন।' : 'Type batter name or pick from squad.'}
                      testId="striker-dropdown"
                    />
                  </div>
                  <div className="w-24 shrink-0">
                    <CompactDropdown
                      value={strikerHand}
                      options={handOptions}
                      onChange={(val) => setStrikerHand(val as 'Right-hand Batsman' | 'Left-hand Batsman')}
                      size="sm"
                      testId="striker-hand-dropdown"
                    />
                  </div>
                </div>
              </div>
            </div>

            {battingTeamSquad.length > 0 && (
              <div className="border-t border-emerald-500/15 pt-2">
                <span className="text-xs font-bold uppercase tracking-wider text-[var(--muted-foreground)] block mb-1">
                  {language === 'bn' ? t('quick_squad_pick') : 'Quick Squad Pick'}:
                </span>
                <div className="flex flex-wrap gap-1">
                  {battingTeamPlayers.slice(0, 6).map((player, idx) => (
                    <button
                      key={`${player.id || 'guest'}-${idx}`}
                      type="button"
                      onClick={() => {
                        setStriker(player.name);
                        setStrikerId(player.id || '');
                      }}
                      className={`font-semibold transition-colors px-2.5 rounded-lg text-caption py-0.5 border ${
                        playerNameKey(striker) === playerNameKey(player.name)
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'bg-[var(--muted)] hover:bg-emerald-500/10 text-[var(--foreground)] border-[var(--border)]'
                      }`}
                    >
                      {player.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Non-Striker */}
          <div className="bg-muted/40 border border-[var(--border)] p-2.5 sm:p-3 rounded-xl space-y-2">
            <div className="flex items-center gap-3">
              <RevealImg index={1}
                src="/assets/illustrations/non_strike_batsman.png"
                alt=""
                aria-hidden="true"
                className="w-10 h-10 object-contain shrink-0 drop-shadow"
              />
              <div className="flex-1 min-w-0">
                <label className="font-bold block text-caption mb-1">
                  {language === 'bn' ? t('non_striker_batsman') : 'Non-Striker Batsman'}
                </label>
                <div className="flex gap-2 items-center">
                  <div className="flex-1 min-w-0">
                    <CompactDropdown
                      value={nonStriker}
                      options={nonStrikerOptions}
                      onChange={(val) => {
                        const v = String(val);
                        setNonStriker(v);
                        setNonStrikerId(uniqueSquadPlayerId(battingTeamPlayers, v));
                      }}
                      allowCustomInput
                      required
                      placeholder={language === 'bn' ? 'নন-স্ট্রাইকার ব্যাটারের নাম' : 'Non-striker batter name'}
                      inputPlaceholder={language === 'bn' ? 'নন-স্ট্রাইকার ব্যাটারের নাম' : 'Non-striker batter name'}
                      size="sm"
                      emptyMessage={language === 'bn' ? 'নাম লিখুন বা স্কোয়াড থেকে বেছে নিন।' : 'Type batter name or pick from squad.'}
                      testId="non-striker-dropdown"
                    />
                  </div>
                  <div className="w-24 shrink-0">
                    <CompactDropdown
                      value={nonStrikerHand}
                      options={handOptions}
                      onChange={(val) => setNonStrikerHand(val as 'Right-hand Batsman' | 'Left-hand Batsman')}
                      size="sm"
                      testId="non-striker-hand-dropdown"
                    />
                  </div>
                </div>
              </div>
            </div>

            {battingTeamSquad.length > 0 && (
              <div className="border-t border-[var(--border)] pt-2">
                <span className="text-xs font-bold uppercase tracking-wider text-[var(--muted-foreground)] block mb-1">
                  {language === 'bn' ? t('quick_squad_pick') : 'Quick Squad Pick'}:
                </span>
                <div className="flex flex-wrap gap-1">
                  {battingTeamPlayers.slice(0, 6).map((player, idx) => (
                    <button
                      key={`${player.id || 'guest'}-${idx}`}
                      type="button"
                      onClick={() => {
                        setNonStriker(player.name);
                        setNonStrikerId(player.id || '');
                      }}
                      className={`font-semibold transition-colors px-2.5 rounded-lg text-caption py-0.5 border ${
                        playerNameKey(nonStriker) === playerNameKey(player.name)
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'bg-[var(--muted)] hover:bg-emerald-500/10 text-[var(--foreground)] border-[var(--border)]'
                      }`}
                    >
                      {player.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* RIGHT COLUMN: BOWLING TEAM & SUBMIT ACTION */}
        <div className="flex flex-col gap-4">
          <div className="floating-card p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between border-b border-[var(--border)] pb-2.5 gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <TeamBadgeIcon type={bowlingTeam === setup.teamA ? 'home' : 'away'} size="sm" showLabel />
                <span className="font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400 truncate text-caption">
                  {language === 'bn' ? t('bowling') : 'Bowling'}: {bowlingTeam}
                </span>
              </div>
              <span className="font-medium shrink-0 text-caption text-[var(--muted-foreground)]">
                {setup.isChaseMode ? (language === 'bn' ? `${setup.targetScore} রান ডিফেন্ড করছে` : `Defending ${setup.targetScore} runs`) : (language === 'bn' ? 'উদ্বোধনী ওভার' : 'Opening Over')}
              </span>
            </div>

            {/* Opening Bowler Input */}
            <div className="bg-blue-500/5 border border-blue-500/20 p-2.5 sm:p-3 rounded-xl space-y-2">
              <div className="flex items-center gap-3">
                <RevealImg index={2}
                  src="/assets/illustrations/opening_bowler.png"
                  alt=""
                  aria-hidden="true"
                  className="w-10 h-10 object-contain shrink-0 drop-shadow"
                />
                <div className="flex-1 min-w-0">
                  <label className="font-bold block text-caption mb-1">
                    {language === 'bn' ? t('opening_bowler') : 'Opening Bowler'}
                  </label>
                  <CompactDropdown
                    value={bowler}
                    options={bowlerOptions}
                    onChange={(val) => {
                      const v = String(val);
                      setBowler(v);
                      setBowlerId(uniqueSquadPlayerId(bowlingTeamPlayers, v));
                    }}
                    allowCustomInput
                    required
                    placeholder={language === 'bn' ? 'উদ্বোধনী বোলারের নাম' : 'Opening bowler name'}
                    inputPlaceholder={language === 'bn' ? 'উদ্বোধনী বোলারের নাম' : 'Opening bowler name'}
                    size="sm"
                    emptyMessage={language === 'bn' ? 'নাম লিখুন বা স্কোয়াড থেকে বেছে নিন।' : 'Type bowler name or pick from squad.'}
                    testId="bowler-dropdown"
                  />
                </div>
              </div>

              {bowlingTeamSquad.length > 0 && (
                <div className="border-t border-blue-500/15 pt-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-[var(--muted-foreground)] block mb-1">
                    {language === 'bn' ? t('quick_squad_pick') : 'Quick Squad Pick'}:
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {bowlingTeamPlayers.slice(0, 6).map((player, idx) => (
                      <button
                        key={`${player.id || 'guest'}-${idx}`}
                        type="button"
                        onClick={() => {
                          setBowler(player.name);
                          setBowlerId(player.id || '');
                        }}
                        className={`font-semibold transition-colors px-2.5 rounded-lg text-caption py-0.5 border ${
                          playerNameKey(bowler) === playerNameKey(player.name)
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'bg-[var(--muted)] hover:bg-blue-500/10 text-[var(--foreground)] border-[var(--border)]'
                        }`}
                      >
                        {player.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Match Snapshot */}
            <div className="bg-muted/50 rounded-xl p-3 text-caption space-y-1.5">
              <span className="font-bold uppercase tracking-wider text-xs text-[var(--muted-foreground)] block">
                {language === 'bn' ? t('match_details_summary') : 'Match Details Summary'}
              </span>
              <div className="flex items-center justify-between text-[var(--foreground)] font-medium">
                <span>{language === 'bn' ? t('total_match_overs') : 'Total Match Overs'}:</span>
                <span className="font-bold num-font">{setup.overs} {language === 'bn' ? t('overs') : 'Overs'}</span>
              </div>
              <div className="flex items-center justify-between text-[var(--foreground)] font-medium">
                <span>{language === 'bn' ? t('toss_result') : 'Toss Result'}:</span>
                <span className="font-semibold">{setup.tossWinner} opted to {setup.tossDecision}</span>
              </div>
              <div className="flex items-center justify-between text-[var(--foreground)] font-medium">
                <span>{language === 'bn' ? t('ground_venue') : 'Ground Venue'}:</span>
                <span className="font-semibold truncate max-w-[200px]">{setup.venue}</span>
              </div>
            </div>
          </div>

          {/* Error Banner */}
          {errorMessage && (
            <div
              data-testid="opening-players-error"
              className="bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400 p-3 rounded-xl text-caption font-bold flex items-center gap-2"
            >
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Submit Action Button */}
          <button
            type="submit"
            disabled={isSubmitting}
            className="flex items-center justify-center bg-emerald-600 hover:bg-emerald-500 font-extrabold shadow-xl shadow-emerald-600/30 transition-all hover:scale-[1.01] active:scale-[0.99] py-3.5 rounded-xl text-body min-h-[50px] w-full gap-2 text-white disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSubmitting ? (
              <span className="flex items-center gap-2">
                <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                <span>{language === 'bn' ? t('starting_match') : 'Starting Match...'}</span>
              </span>
            ) : (
              <>
                {setup.isChaseMode ? (
                  <img
                    src="/assets/illustrations/chase_batsman.png"
                    alt=""
                    aria-hidden="true"
                    className="object-contain w-5 h-5"
                  />
                ) : (
                  <Play className="fill-current w-4 h-4" />
                )}
                <span>{setup.isChaseMode ? (language === 'bn' ? t('start_target_chase') : 'Start Target Chase Scoring') : (language === 'bn' ? t('start_live_scoring') : 'Start Live Scoring')}</span>
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
