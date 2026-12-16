'use client';

import React, { useState, useEffect } from 'react';
import { X, Edit3, AlertTriangle, CheckCircle2, RotateCcw } from 'lucide-react';
import { DomainEvent, BallInput, DismissalType } from '@/domain/cricket/types';
import { PRIMARY_DISMISSAL_TYPES } from '@/domain/cricket/dismissals';
import { SHOT_ZONE_NAMES, isValidShotZone } from '@/domain/cricket/wagonWheel';
import { CompactDropdown } from '@/components/common/CompactDropdown';
import { UnifiedModal } from '@/components/overlay/UnifiedModal';
import { useLanguage } from '@/context/LanguageContext';

export interface HistoricalBallEditModalProps {
  isOpen: boolean;
  onClose: () => void;
  ballEvent: DomainEvent | null;
  ballIndex: number;
  inningsNumber: number;
  onSave: (ballIndex: number, inningsNumber: number, updatedInput: BallInput) => void;
}

export interface HistoricalBallEditPrefill {
  runsScored: number;
  deliveryType: 'legal' | 'wide' | 'no_ball' | 'byes' | 'leg_byes';
  isWicket: boolean;
  isRetiredHurt: boolean;
  dismissalType: DismissalType;
  isStrikerOut: boolean;
  fielderName: string;
  newBatsmanName: string;
  newBatsmanHand: 'Right-hand Batsman' | 'Left-hand Batsman';
  shotZone: number | null;
}

/**
 * Production Readiness 2026-12-16 (A1): the engine's BALL_SCORED
 * payload does NOT carry fielderName / newBatsmanName /
 * isStrikerOut at the top level — they live only in
 * payload.ballInput (top-level copies appear only after a
 * historical edit rewrites the payload). Pre-filling from the
 * top level alone opened the editor with the fielder and
 * incoming batter blank and the dismissed batter defaulted to
 * the striker, so saving an unrelated correction silently
 * rewrote who was out and who came in. Top level wins when
 * present (post-edit payloads), ballInput is the fallback.
 */
export function historicalBallEditPrefill(
  payload: Record<string, any> | null | undefined,
): HistoricalBallEditPrefill {
  const p = payload ?? {};
  const bi = (p.ballInput ?? {}) as Record<string, any>;
  const pick = <T,>(top: T | undefined, nested: T | undefined): T | undefined =>
    top !== undefined && top !== null && top !== '' ? top : nested;
  const isWicket = !!(p.isWicket ?? bi.isWicket);
  const dismissalType = (pick(p.dismissalType, bi.dismissalType) ||
    'Bowled') as DismissalType;
  const storedZone = p.shotZone ?? bi.shotZone;
  return {
    runsScored: p.runsScored ?? bi.runsScored ?? 0,
    deliveryType:
      p.isWide ?? bi.isWide
        ? 'wide'
        : p.isNoBall ?? bi.isNoBall
          ? 'no_ball'
          : p.isByes ?? bi.isByes
            ? 'byes'
            : p.isLegByes ?? bi.isLegByes
              ? 'leg_byes'
              : 'legal',
    isWicket,
    isRetiredHurt:
      bi.isRetiredHurt === true ||
      (dismissalType === 'Retired Hurt' && !isWicket),
    dismissalType,
    isStrikerOut: (p.isStrikerOut ?? bi.isStrikerOut) !== false,
    fielderName: pick(p.fielderName, bi.fielderName) || '',
    newBatsmanName: pick(p.newBatsmanName, bi.newBatsmanName) || '',
    newBatsmanHand:
      (p.newBatsmanHand ?? bi.newBatsmanHand) === 'Left-hand Batsman'
        ? 'Left-hand Batsman'
        : 'Right-hand Batsman',
    shotZone: isValidShotZone(storedZone) ? storedZone : null,
  };
}

export function HistoricalBallEditModal({
  isOpen,
  onClose,
  ballEvent,
  ballIndex,
  inningsNumber,
  onSave,
}: HistoricalBallEditModalProps) {
  const { t } = useLanguage();
  const [runsScored, setRunsScored] = useState(0);
  const [deliveryType, setDeliveryType] = useState<'legal' | 'wide' | 'no_ball' | 'byes' | 'leg_byes'>('legal');
  const [isWicket, setIsWicket] = useState(false);
  // Bug hunt 3 C3-1: a retired-hurt ball is stored post-conversion
  // (isWicket=false, flag on ballInput.isRetiredHurt), so pre-filling
  // from isWicket alone dropped the retirement on save. Track it and
  // re-send it so the replay re-applies the retirement.
  const [isRetiredHurt, setIsRetiredHurt] = useState(false);
  const [dismissalType, setDismissalType] = useState<DismissalType>('Bowled');
  const [isStrikerOut, setIsStrikerOut] = useState(true);
  const [fielderName, setFielderName] = useState('');
  const [newBatsmanName, setNewBatsmanName] = useState('');
  // The incoming batter's hand, pre-filled from the stored
  // ballInput (balls recorded before the wicket flow collected a
  // hand carry none — the Right-hand default below then matches
  // the placeholder default those records already play with).
  const [newBatsmanHand, setNewBatsmanHand] = useState<'Right-hand Batsman' | 'Left-hand Batsman'>('Right-hand Batsman');
  // Wagon Wheel Phase 4: the ball's recorded shot zone, pre-filled
  // from the stored payload. The engine keeps the stored zone when
  // an edit sends none, so this only ever overrides on a new pick.
  const [shotZone, setShotZone] = useState<number | null>(null);
  // Bug Hunt 7 (2026-12-08): tapping the selected chip again
  // CLEARS the zone — previously a mis-tapped zone could be
  // changed but never removed. The flag travels as
  // BallInput.clearShotZone because an omitted zone means
  // "preserve the stored one" to the engine.
  const [zoneCleared, setZoneCleared] = useState(false);

  // Pre-fill state when ballEvent changes
  useEffect(() => {
    if (!ballEvent || !ballEvent.payload) return;
    const prefill = historicalBallEditPrefill(ballEvent.payload);
    setRunsScored(prefill.runsScored);
    setDeliveryType(prefill.deliveryType);
    setIsWicket(prefill.isWicket);
    setIsRetiredHurt(prefill.isRetiredHurt);
    setDismissalType(prefill.dismissalType);
    setIsStrikerOut(prefill.isStrikerOut);
    setFielderName(prefill.fielderName);
    setNewBatsmanName(prefill.newBatsmanName);
    setNewBatsmanHand(prefill.newBatsmanHand);
    setShotZone(prefill.shotZone);
    setZoneCleared(false);
  }, [ballEvent]);

  const p = ballEvent?.payload || {};
  const overNumber = p.overNumber ?? 1;
  const ballNumber = p.ballNumber ?? (ballIndex + 1);

  const handleSave = () => {
    // C3-1: when the ball being edited was a retirement and the user
    // has not turned it into a genuine wicket, re-send the retirement
    // (flag + 'Retired Hurt' type) so the engine's conversion re-fires
    // on replay instead of un-retiring the batter.
    const keepsRetirement = isRetiredHurt && !isWicket;
    const updatedInput: BallInput = {
      runsScored,
      isWide: deliveryType === 'wide',
      isNoBall: deliveryType === 'no_ball',
      isByes: deliveryType === 'byes',
      isLegByes: deliveryType === 'leg_byes',
      isWicket,
      dismissalType: isWicket
        ? dismissalType
        : keepsRetirement
          ? 'Retired Hurt'
          : undefined,
      fielderName: isWicket && fielderName.trim() ? fielderName.trim() : undefined,
      newBatsmanName: isWicket && newBatsmanName.trim() ? newBatsmanName.trim() : undefined,
      newBatsmanHand: isWicket && newBatsmanName.trim() ? newBatsmanHand : undefined,
      isStrikerOut,
      ...(keepsRetirement ? { isRetiredHurt: true } : {}),
      // Zones exist only for balls off the bat; when the edit turns
      // the delivery into a wide/bye/leg-bye the pick is dropped
      // here and the engine's attribution excludes it anyway.
      ...(zoneCleared
        ? { clearShotZone: true }
        : shotZone !== null &&
            deliveryType !== 'wide' &&
            deliveryType !== 'byes' &&
            deliveryType !== 'leg_byes'
          ? { shotZone }
          : {}),
    };

    onSave(ballIndex, inningsNumber, updatedInput);
    onClose();
  };

  return (
    <UnifiedModal
      open={isOpen && !!ballEvent}
      onClose={onClose}
      overlayId="historical-ball-edit-modal"
      ariaLabel={t('hbe_edit_delivery', 'Edit delivery')}
      className="max-w-md p-4 sm:p-5 space-y-4"
    >
          {/* Header */}
          <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
            <div className="flex items-center gap-2.5">
              <div className="bg-emerald-500/15 border border-emerald-500/30 p-2 rounded-xl text-emerald-600 dark:text-emerald-400">
                <Edit3 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-extrabold text-base leading-tight">
                  {`${t('hbe_title_pre', 'Edit Delivery: Over')} ${overNumber}.${ballNumber}`}
                </h3>
                <p className="text-xs text-[var(--muted-foreground)]">
                  {`${t('hbe_sub_pre', 'Innings')} ${inningsNumber} ${t('hbe_sub_mid', '• Ball #')}${ballIndex + 1}`}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-[var(--muted)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
              aria-label={t('hbe_close', 'Close')}
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Notice Alert */}
          <div className="bg-amber-500/10 border border-amber-500/25 rounded-xl p-2.5 flex items-start gap-2 text-xs text-amber-600 dark:text-amber-400">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <p className="leading-snug">
              {t('hbe_notice', 'Deterministic Replay: Editing this delivery will recompute all subsequent overs, partnerships, bowler figures, and match totals.')}
            </p>
          </div>

          {/* Runs Scored Selector */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-[var(--foreground)] block">
              {t('hbe_runs_scored', 'Runs Scored')}
            </label>
            <div className="grid grid-cols-7 gap-1">
              {[0, 1, 2, 3, 4, 5, 6].map((num) => (
                <button
                  key={num}
                  type="button"
                  onClick={() => setRunsScored(num)}
                  className={`py-2 rounded-xl font-black text-sm transition-all active:scale-95 ${
                    runsScored === num
                      ? 'bg-[var(--primary)] text-[var(--primary-foreground)] shadow-xs scale-105'
                      : 'bg-[var(--muted)] text-[var(--foreground)] hover:bg-[var(--border)]'
                  }`}
                >
                  {num}
                </button>
              ))}
            </div>
          </div>

          {/* Delivery Type Selector */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold text-[var(--foreground)] block">
              {t('delivery_type', 'Delivery Type')}
            </label>
            <div className="grid grid-cols-3 gap-1 text-xs">
              {[
                { id: 'legal', label: t('hbe_legal', 'Legal Ball') },
                { id: 'wide', label: t('hbe_wide', 'Wide (Wd)') },
                { id: 'no_ball', label: t('hbe_no_ball', 'No Ball (Nb)') },
                { id: 'byes', label: t('hbe_byes', 'Byes (B)') },
                { id: 'leg_byes', label: t('hbe_leg_byes', 'Leg Byes (LB)') },
              ].map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setDeliveryType(item.id as 'legal' | 'wide' | 'no_ball' | 'byes' | 'leg_byes')}
                  className={`py-2 px-1 rounded-xl font-bold transition-all truncate text-center ${
                    deliveryType === item.id
                      ? 'bg-[var(--primary)] text-[var(--primary-foreground)] shadow-xs'
                      : 'bg-[var(--muted)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {/* Shot Zone Selector (Wagon Wheel) — only for balls off
              the bat that scored; hidden for wides / byes /
              leg-byes and for dots (a dot has no shot direction —
              TAIMUR's capture rule, Bug Hunt 7). Tapping the
              selected chip again clears the recorded zone. */}
          {deliveryType !== 'wide' && deliveryType !== 'byes' && deliveryType !== 'leg_byes' && runsScored > 0 && (
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-[var(--foreground)] block">
                {t('wagon_shot_zone', 'Shot Zone (Wagon Wheel)')}
              </label>
              <div className="flex flex-wrap gap-1">
                {SHOT_ZONE_NAMES.map((name, zone) => (
                  <button
                    key={name}
                    type="button"
                    data-testid={`edit-zone-${zone}`}
                    onClick={() => {
                      if (shotZone === zone) {
                        setShotZone(null);
                        setZoneCleared(true);
                      } else {
                        setShotZone(zone);
                        setZoneCleared(false);
                      }
                    }}
                    className={`py-1.5 px-2 rounded-lg font-bold text-sm transition-all active:scale-95 ${
                      shotZone === zone
                        ? 'bg-amber-500 text-slate-950 shadow-xs'
                        : 'bg-[var(--muted)] text-[var(--foreground)] hover:bg-[var(--border)]'
                    }`}
                  >
                    {name}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Wicket Section */}
          <div className="space-y-2 border-t border-[var(--border)] pt-3">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-[var(--foreground)] flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isWicket}
                  onChange={(e) => setIsWicket(e.target.checked)}
                  className="rounded w-4 h-4 text-emerald-600 focus-visible:ring-emerald-500"
                />
                <span>{t('hbe_wicket_delivery', 'Wicket on this delivery')}</span>
              </label>
              {isWicket && (
                <span className="text-sm font-bold text-red-500 uppercase tracking-wider">
                  {t('hbe_out', 'OUT')}
                </span>
              )}
            </div>

            {isWicket && (
              <div className="space-y-2.5 bg-muted/40 p-3 rounded-xl border border-red-500/20 text-xs">
                {/* Dismissal Type */}
                <div>
                  <label className="font-semibold text-[var(--muted-foreground)] block mb-1">
                    {t('hbe_dismissal_type', 'Dismissal Type')}
                  </label>
                  <CompactDropdown
                    value={dismissalType}
                    options={PRIMARY_DISMISSAL_TYPES.map((d) => ({ value: d, label: d }))}
                    onChange={(val) => setDismissalType(val as DismissalType)}
                    size="sm"
                    testId="historical-dismissal-dropdown"
                  />
                </div>

                {/* Who was out */}
                <div className="flex items-center gap-2">
                  <label className="font-semibold text-[var(--muted-foreground)] shrink-0">
                    {t('hbe_out_batter', 'Out Batter:')}
                  </label>
                  <div className="flex items-center gap-1.5 flex-1">
                    <button
                      type="button"
                      onClick={() => setIsStrikerOut(true)}
                      className={`flex-1 py-1 px-2 rounded-lg font-bold text-center ${
                        isStrikerOut
                          ? 'bg-red-600 text-white shadow-xs'
                          : 'bg-[var(--card)] border border-[var(--border)] text-[var(--muted-foreground)]'
                      }`}
                    >
                      {t('striker', 'Striker')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsStrikerOut(false)}
                      className={`flex-1 py-1 px-2 rounded-lg font-bold text-center ${
                        !isStrikerOut
                          ? 'bg-red-600 text-white shadow-xs'
                          : 'bg-[var(--card)] border border-[var(--border)] text-[var(--muted-foreground)]'
                      }`}
                    >
                      {t('non_striker', 'Non-Striker')}
                    </button>
                  </div>
                </div>

                {/* Fielder Name */}
                {['Caught', 'Run Out', 'Stumped'].includes(dismissalType) && (
                  <div>
                    <label className="font-semibold text-[var(--muted-foreground)] block mb-1">
                      {t('hbe_fielder_name', 'Fielder Name')}
                    </label>
                    <input
                      type="text"
                      value={fielderName}
                      onChange={(e) => setFielderName(e.target.value)}
                      placeholder={t('hbe_fielder_ph', 'Enter fielder name...')}
                      className="w-full bg-[var(--card)] border border-[var(--input-border)] rounded-lg p-2 font-medium text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                    />
                  </div>
                )}

                {/* Incoming Batter Name */}
                <div>
                  <label className="font-semibold text-[var(--muted-foreground)] block mb-1">
                    {t('hbe_new_batter', 'New Batter Name')}
                  </label>
                  <input
                    type="text"
                    value={newBatsmanName}
                    onChange={(e) => setNewBatsmanName(e.target.value)}
                    placeholder={t('hbe_new_batter_ph', 'Enter incoming batter name...')}
                    className="w-full bg-[var(--card)] border border-[var(--input-border)] rounded-lg p-2 font-medium text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                  />
                </div>

                {/* Incoming Batter Hand — same RHB/LHB toggle as the
                    live wicket flow, so an edited ball can correct
                    the hand its replay stamps on the incoming record. */}
                <div className="flex gap-2" role="group" aria-label={t('score_incoming_hand', 'Incoming batter batting hand')}>
                  {(['Right-hand Batsman', 'Left-hand Batsman'] as const).map((hand) => (
                    <button
                      key={hand}
                      type="button"
                      onClick={() => setNewBatsmanHand(hand)}
                      aria-pressed={newBatsmanHand === hand}
                      className={`flex-1 py-2 rounded-lg text-xs font-extrabold border transition-colors ${newBatsmanHand === hand ? 'bg-[var(--primary)] text-[var(--primary-foreground)] border-emerald-600' : 'bg-[var(--muted)] text-[var(--muted-foreground)] border-[var(--border)]'}`}
                    >
                      {hand === 'Right-hand Batsman' ? 'RHB · Right-hand' : 'LHB · Left-hand'}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Action Buttons */}
          <div className="flex items-center gap-2 pt-2 border-t border-[var(--border)]">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 py-2.5 rounded-xl border border-[var(--border)] bg-[var(--muted)] hover:bg-[var(--border)] font-bold text-xs text-[var(--foreground)] transition-colors active:scale-95"
            >
              {t('cancel', 'Cancel')}
            </button>

            <button
              type="button"
              onClick={handleSave}
              className="flex-1 py-2.5 rounded-xl bg-[var(--primary)] hover:opacity-90 font-extrabold text-xs text-[var(--primary-foreground)] shadow-md shadow-emerald-600/30 transition-transform active:scale-95 flex items-center justify-center gap-1.5"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{t('hbe_save_replay', 'Save & Replay')}</span>
            </button>
          </div>
    </UnifiedModal>
  );
}
