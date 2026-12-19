'use client';

import React, { useState, useMemo, useEffect, useRef } from 'react';
import { UnifiedModal } from '@/components/overlay/UnifiedModal';
import { Entrance } from '@/components/motion/Entrance';
import { X, CloudRain, CheckCircle2, AlertTriangle, Info, Scale, ShieldCheck, RotateCcw } from 'lucide-react';
import { DlsEngine } from '@/domain/cricket/dls/DlsEngine';
import { useLanguage } from '@/context/LanguageContext';
import { BackButton } from '@/components/navigation';
import { CompactDropdown } from '@/components/common/CompactDropdown';

export interface DlsModalProps {
  isOpen: boolean;
  onClose: () => void;
  originalOvers: number;
  team1Score: number;
  currentOversBowled?: number;
  currentWicketsLost?: number;
  currentRuns?: number;
  isDlsApplied?: boolean;
  currentTotalOvers?: number;
  /** The target currently in force (from the stored applied DLS
   *  state), shown in the active banner so a fresh recalculation is
   *  never mistaken for the applied number (Ultimate audit F3). */
  appliedTarget?: number;
  appliedOvers?: number;
  onApplyTarget?: (
    revisedTarget: number,
    revisedTotalOvers: number,
    resources?: { team1ResourcePct: number; team2ResourcePct: number; g50: number },
  ) => void;
  onResetDls?: () => void;
  onConcludeDls?: () => void;
}

/**
 * Number input for the DLS calculator that does NOT fight the user.
 *
 * The previous inline inputs clamped and re-parsed on EVERY keystroke
 * (e.g. `Math.max(5, parseInt(v) || 20)`), which corrupts typing:
 * entering "20" in Original Overs (min 5) produced "50" — the first
 * keystroke "2" was clamped up to 5, then the "0" appended to it.
 * Clearing a field instantly forced a 0/1/20 back into it, and decimal
 * overs like "10.3" could never be typed because the "." was eaten by
 * the controlled value snapping back.
 *
 * This input keeps a local text buffer while focused, commits parsed
 * values live WITHOUT clamping, and only clamps on blur.
 */
export function DlsNumberInput({
  value,
  onCommit,
  min,
  max,
  step,
  allowDecimal = false,
  className = '',
}: {
  value: number;
  onCommit: (n: number) => void;
  min?: number;
  max?: number;
  step?: string;
  allowDecimal?: boolean;
  className?: string;
}) {
  const [text, setText] = useState<string>(String(value));
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) setText(String(value));
  }, [value]);

  const parse = (raw: string): number => {
    return allowDecimal ? parseFloat(raw) : parseInt(raw, 10);
  };

  return (
    <input
      type="number"
      step={step}
      min={min}
      max={max}
      value={text}
      onFocus={() => {
        focusedRef.current = true;
      }}
      onChange={(e) => {
        const raw = e.target.value;
        setText(raw);
        const n = parse(raw);
        if (!isNaN(n)) onCommit(n);
      }}
      onBlur={() => {
        focusedRef.current = false;
        let n = parse(text);
        if (isNaN(n)) n = value;
        if (min !== undefined && n < min) n = min;
        if (max !== undefined && n > max) n = max;
        setText(String(n));
        onCommit(n);
      }}
      className={className}
    />
  );
}

export function DlsModal({
  isOpen,
  onClose,
  originalOvers,
  team1Score,
  currentOversBowled = 0,
  currentWicketsLost = 0,
  currentRuns = 0,
  isDlsApplied = false,
  currentTotalOvers,
  appliedTarget,
  appliedOvers,
  onApplyTarget,
  onResetDls,
  onConcludeDls,
}: DlsModalProps) {
  const { language, t } = useLanguage();

  // Tab State: '2nd_innings_curtailed' | '1st_innings_interruption' | 'live_par_score'
  const [calculationMode, setCalculationMode] = useState<
    '2nd_innings_curtailed' | '1st_innings_interruption' | 'live_par_score'
  >('2nd_innings_curtailed');

  // Input states - strictly isolated from applied match state until explicit confirmation
  const [t1Score, setT1Score] = useState<number>(team1Score);
  const [matchOvers, setMatchOvers] = useState<number>(originalOvers);
  const [t1Bowled, setT1Bowled] = useState<number>(originalOvers);
  const [t1Wkts, setT1Wkts] = useState<number>(0);
  const [revisedOvers, setRevisedOvers] = useState<number>(
    isDlsApplied && currentTotalOvers ? currentTotalOvers : Math.max(5, originalOvers - 5)
  );
  const [t2Bowled, setT2Bowled] = useState<number>(currentOversBowled);
  const [wktsLost, setWktsLost] = useState<number>(currentWicketsLost);
  const [t2Runs, setT2Runs] = useState<number>(currentRuns);

  // Validation and safe confirmation state
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showConfirmOverride, setShowConfirmOverride] = useState(false);

  // Sync state if props update when modal opens
  React.useEffect(() => {
    setT1Score(team1Score);
    setMatchOvers(originalOvers);
    setT2Bowled(currentOversBowled);
    setWktsLost(currentWicketsLost);
    setT2Runs(currentRuns);
    if (isDlsApplied && currentTotalOvers) {
      setRevisedOvers(currentTotalOvers);
    }
    setErrorMessage(null);
    setShowConfirmOverride(false);
  }, [team1Score, originalOvers, currentOversBowled, currentWicketsLost, currentRuns, isDlsApplied, currentTotalOvers]);

  // Compute DLS reactively
  const dlsResult = useMemo(() => {
    return DlsEngine.calculate({
      originalOvers: matchOvers,
      team1TotalRuns: t1Score,
      team1OversBowled: calculationMode === '1st_innings_interruption' ? t1Bowled : matchOvers,
      team1WicketsLost: calculationMode === '1st_innings_interruption' ? t1Wkts : 0,
      team2OversAvailable: calculationMode === 'live_par_score' ? matchOvers : revisedOvers,
      team2WicketsLost: wktsLost,
      team2CurrentOversBowled: t2Bowled,
      team2CurrentRuns: t2Runs,
      matchType: matchOvers <= 20 ? 'T20' : 'ODI',
    });
  }, [calculationMode, matchOvers, t1Score, t1Bowled, t1Wkts, revisedOvers, wktsLost, t2Bowled, t2Runs]);

  const handleApply = () => {
    setErrorMessage(null);
    if (!dlsResult || isNaN(dlsResult.revisedTarget) || dlsResult.revisedTarget <= 0) {
      setErrorMessage(t('dls_err_invalid_target', 'Invalid DLS target calculation. Please verify inputs.'));
      return;
    }
    if (!dlsResult.oversAvailable || isNaN(dlsResult.oversAvailable) || dlsResult.oversAvailable <= 0) {
      setErrorMessage(t('dls_err_invalid_overs', 'Invalid available overs.'));
      return;
    }
    if (dlsResult.oversAvailable > matchOvers) {
      setErrorMessage(`${t('dls_err_revised_pre', 'Revised overs cannot exceed original match overs (')}${matchOvers}${t('dls_err_revised_post', ').')}`);
      return;
    }

    // Requirement 10: If DLS is already active, require explicit confirmation before applying changes
    if (isDlsApplied && !showConfirmOverride) {
      setShowConfirmOverride(true);
      return;
    }

    if (onApplyTarget) {
      try {
        onApplyTarget(dlsResult.revisedTarget, dlsResult.oversAvailable, {
          team1ResourcePct: dlsResult.team1ResourcePct,
          team2ResourcePct: dlsResult.team2ResourcePct,
          g50: dlsResult.g50,
        });
        setShowConfirmOverride(false);
        onClose();
      } catch (err: any) {
        setErrorMessage(err?.message || t('dls_err_apply', 'Failed to apply DLS target.'));
      }
    }
  };

  const handleReset = () => {
    if (onResetDls) {
      onResetDls();
    }
    setShowConfirmOverride(false);
    setErrorMessage(null);
    onClose();
  };

  const handleCancel = () => {
    setShowConfirmOverride(false);
    setErrorMessage(null);
    onClose();
  };

  // Lifecycle (scroll lock, Escape) is owned by UnifiedModal;
  // Escape funnels through onClose = handleCancel, as before.
  return (
    <UnifiedModal open={isOpen} onClose={handleCancel} overlayId="dls-modal" ariaLabel={t('dls_title', 'DLS Rain Interruption Calculator')} className="max-w-xl p-4 sm:p-6 space-y-4">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
            <div className="flex items-center gap-2.5">
              <div className="bg-blue-500/15 border border-blue-500/30 p-2 rounded-xl text-blue-600 dark:text-blue-400">
                <CloudRain className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-1.5">
                  <h3 className="font-extrabold text-base leading-tight">
                    {t('dls_title', 'DLS Rain Interruption Calculator')}
                  </h3>
                  <span className="text-xs uppercase font-bold px-1.5 py-0.5 rounded-full bg-blue-500/15 text-blue-600 dark:text-blue-400 border border-blue-500/30">
                    {t('dls_standard', 'Standard')}
                  </span>
                </div>
                <p className="text-xs text-[var(--muted-foreground)]">
                  {t('dls_subtitle', 'ICC Approved Duckworth-Lewis-Stern Standard Method')}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <BackButton
                onClick={handleCancel}
                label="Done"
                size="sm"
                variant="tinted"
                title={t('dls_close_title', 'Close DLS Calculator')}
              />
            </div>
          </div>

          {/* Validation Error Message */}
          {errorMessage && (
            <Entrance className="flex items-center gap-2 bg-rose-500/15 border border-rose-500/30 text-rose-600 dark:text-rose-400 p-2.5 rounded-xl text-xs font-bold">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMessage}</span>
            </Entrance>
          )}

          {/* Explicit Confirmation Banner for already applied DLS updates */}
          {showConfirmOverride && isDlsApplied && (
            <Entrance className="bg-amber-500/15 border border-amber-500/40 p-3 rounded-xl text-xs space-y-2 text-[var(--foreground)]">
              <div className="flex items-center gap-2 font-bold text-amber-600 dark:text-amber-400">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  {t('dls_confirm_title', 'Confirm DLS Target Update')}
                </span>
              </div>
              <p className="text-sm text-[var(--muted-foreground)] leading-tight">
                {`${t('dls_confirm_pre', 'DLS is already active on this match. Are you sure you want to update the match target to')} ${dlsResult.revisedTarget} ${t('dls_confirm_mid', 'runs from')} ${dlsResult.oversAvailable} ${t('dls_confirm_post', 'overs?')}`}
              </p>
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    if (onApplyTarget) {
                      onApplyTarget(dlsResult.revisedTarget, dlsResult.oversAvailable, {
          team1ResourcePct: dlsResult.team1ResourcePct,
          team2ResourcePct: dlsResult.team2ResourcePct,
          g50: dlsResult.g50,
        });
                    }
                    setShowConfirmOverride(false);
                    onClose();
                  }}
                  className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-extrabold text-xs shadow-xs transition-transform active:scale-95"
                >
                  {t('dls_confirm_apply', 'Confirm & Apply Update')}
                </button>
                <button
                  type="button"
                  onClick={() => setShowConfirmOverride(false)}
                  className="px-3 py-1.5 rounded-lg bg-[var(--muted)] hover:bg-[var(--border)] text-[var(--foreground)] font-bold text-xs"
                >
                  {t('cancel', 'Cancel')}
                </button>
              </div>
            </Entrance>
          )}

          {/* Active DLS Status Banner */}
          {isDlsApplied && (
            <div className="flex items-center justify-between bg-emerald-500/10 border border-emerald-500/30 px-3 py-2 rounded-xl text-xs text-emerald-600 dark:text-emerald-400 font-bold">
              <div className="flex items-center gap-1.5 min-w-0">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-500" />
                <span className="truncate">
                  {t('dls_active', 'DLS is currently applied to this match')}
                  {typeof appliedTarget === 'number' && appliedTarget > 0
                    ? ` ${t('dls_current_target_pre', '— Current target')} ${appliedTarget}${appliedOvers ? ` (${appliedOvers} ${t('dls_overs_word', 'overs')})` : ''}`
                    : ''}
                </span>
              </div>
              {onResetDls && (
                <button
                  type="button"
                  onClick={handleReset}
                  className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-600 dark:text-rose-400 font-extrabold text-sm transition-colors border border-rose-500/30 shrink-0 ml-2 active:scale-95"
                >
                  {t('dls_disable', 'Disable DLS')}
                </button>
              )}
            </div>
          )}

          {/* Mode Switcher Tabs */}
          <div className="flex bg-muted/70 p-1 rounded-xl border border-[var(--border)] gap-1 text-xs font-bold">
            <button
              type="button"
              onClick={() => setCalculationMode('2nd_innings_curtailed')}
              className={`flex-1 py-1.5 px-2 rounded-lg transition-all text-center truncate ${
                calculationMode === '2nd_innings_curtailed'
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
              }`}
            >
              {t('dls_tab_reduced', '2nd Innings Reduced')}
            </button>
            <button
              type="button"
              onClick={() => setCalculationMode('1st_innings_interruption')}
              className={`flex-1 py-1.5 px-2 rounded-lg transition-all text-center truncate ${
                calculationMode === '1st_innings_interruption'
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
              }`}
            >
              {t('dls_tab_rain', '1st Innings Rain')}
            </button>
            <button
              type="button"
              onClick={() => setCalculationMode('live_par_score')}
              className={`flex-1 py-1.5 px-2 rounded-lg transition-all text-center truncate ${
                calculationMode === 'live_par_score'
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
              }`}
            >
              {t('dls_tab_par', 'Live Par Score')}
            </button>
          </div>

          {/* Revised Target / Par Score Hero Box */}
          <div className="bg-gradient-to-tr from-blue-600/15 via-blue-500/5 to-transparent border border-blue-500/30 rounded-2xl p-4 text-center space-y-1.5">
            <span className="text-sm font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400 block">
              {calculationMode === 'live_par_score'
                ? t('dls_par_label', 'Current DLS Par Score')
                : t('dls_revised_label', 'Revised Target Score')}
            </span>

            <div className="flex items-baseline justify-center gap-2">
              <span className="text-3xl sm:text-4xl font-black num-font text-blue-600 dark:text-blue-400">
                {calculationMode === 'live_par_score' ? dlsResult.parScore : dlsResult.revisedTarget}
              </span>
              <span className="text-sm font-semibold text-[var(--muted-foreground)]">
                {calculationMode === 'live_par_score'
                  ? `${t('dls_par_pre', 'runs at')} ${t2Bowled} ${t('dls_par_post', 'ov')}`
                  : `${t('dls_rev_pre', 'from')} ${dlsResult.oversAvailable} ${t('dls_rev_post', 'overs')}`}
              </span>
            </div>

            <p className="text-xs text-[var(--muted-foreground)] leading-relaxed pt-1">
              {language === 'bn' ? dlsResult.explanationBn : dlsResult.explanationEn}
            </p>

            {/* Resource comparison pills */}
            <div className="flex items-center justify-center flex-wrap gap-2 pt-1 text-xs">
              <span className="inline-flex items-center gap-1 bg-[var(--muted)] px-2.5 py-1 rounded-lg font-medium text-[var(--foreground)] border border-[var(--border)]">
                <span className="text-[var(--muted-foreground)]">{t('dls_team1_r1', 'Team 1 (R1):')}</span>
                <span className="font-bold num-font text-emerald-600 dark:text-emerald-400">{dlsResult.team1ResourcePct}%</span>
              </span>
              <span className="inline-flex items-center gap-1 bg-[var(--muted)] px-2.5 py-1 rounded-lg font-medium text-[var(--foreground)] border border-[var(--border)]">
                <span className="text-[var(--muted-foreground)]">{t('dls_team2_r2', 'Team 2 (R2):')}</span>
                <span className="font-bold num-font text-blue-600 dark:text-blue-400">{dlsResult.team2ResourcePct}%</span>
              </span>
              {dlsResult.runsAdjustment !== 0 && (
                <span className="inline-flex items-center gap-1 bg-[var(--muted)] px-2.5 py-1 rounded-lg font-medium text-[var(--foreground)] border border-[var(--border)]">
                  <span className="text-[var(--muted-foreground)]">{t('dls_adjustment', 'Adjustment:')}</span>
                  <span className={`font-bold num-font ${dlsResult.runsAdjustment > 0 ? 'text-purple-600 dark:text-purple-400' : 'text-amber-600 dark:text-amber-400'}`}>
                    {dlsResult.runsAdjustment > 0 ? `+${dlsResult.runsAdjustment}` : dlsResult.runsAdjustment} {t('dls_runs_word', 'runs')}
                  </span>
                </span>
              )}
            </div>

            {/* Minimum Overs Warning */}
            {!dlsResult.isMinimumOversMet && (
              <div className="mt-2 flex items-center justify-center gap-1.5 text-xs font-bold text-amber-600 dark:text-amber-400 bg-amber-500/10 border border-amber-500/20 py-1.5 px-3 rounded-xl">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  {`${t('dls_min_warn_pre', 'Warning: ICC requires at least')} ${dlsResult.minimumOversRequired} ${t('dls_min_warn_post', 'overs per side for a result.')}`}
                </span>
              </div>
            )}
          </div>

          {/* Interactive Input Parameters */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            {/* Team 1 Total Runs */}
            <div className="space-y-1">
              <label className="font-bold text-[var(--foreground)]">
                {t('dls_t1_score', 'Team 1 Total Score')}
              </label>
              <DlsNumberInput
                min={0}
                value={t1Score}
                onCommit={setT1Score}
                className="w-full bg-[var(--muted)] border border-[var(--input-border)] rounded-xl p-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 font-black text-sm"
              />
            </div>

            {/* Original Match Overs */}
            <div className="space-y-1">
              <label className="font-bold text-[var(--foreground)]">
                {t('dls_orig_overs', 'Original Match Overs')}
              </label>
              <DlsNumberInput
                min={5}
                max={50}
                value={matchOvers}
                onCommit={setMatchOvers}
                className="w-full bg-[var(--muted)] border border-[var(--input-border)] rounded-xl p-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 font-black text-sm"
              />
            </div>

            {/* Conditional Input based on Mode */}
            {calculationMode === '1st_innings_interruption' ? (
              <>
                <div className="space-y-1">
                  <label className="font-bold text-[var(--foreground)]">
                    {t('dls_t1_batted', 'Team 1 Overs Batted')}
                  </label>
                  <DlsNumberInput
                    step="0.1"
                    min={1}
                    max={matchOvers}
                    allowDecimal
                    value={t1Bowled}
                    onCommit={setT1Bowled}
                    className="w-full bg-[var(--muted)] border border-[var(--input-border)] rounded-xl p-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 font-black text-sm"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-[var(--foreground)]">
                    {t('dls_t1_wkts', 'Team 1 Wickets Lost')}
                  </label>
                  <CompactDropdown
                    value={t1Wkts}
                    options={[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((w) => ({
                      value: w,
                      label: `${w} ${w === 1 ? t('dls_wicket_word', 'Wicket') : t('wickets', 'Wickets')}`,
                    }))}
                    onChange={(val) => setT1Wkts(Number(val))}
                    size="sm"
                    testId="dls-team1-wkts-dropdown"
                  />
                </div>
              </>
            ) : (
              <>
                {/* Revised 2nd Innings Overs Available */}
                <div className="space-y-1">
                  <label className="font-bold text-[var(--foreground)]">
                    {t('dls_revised_overs', 'Revised 2nd Innings Overs')}
                  </label>
                  <DlsNumberInput
                    min={1}
                    max={matchOvers}
                    value={revisedOvers}
                    onCommit={setRevisedOvers}
                    className="w-full bg-[var(--muted)] border border-[var(--input-border)] rounded-xl p-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 font-black text-sm text-blue-600 dark:text-blue-400"
                  />
                </div>

                {/* Wickets lost at interruption */}
                <div className="space-y-1">
                  <label className="font-bold text-[var(--foreground)]">
                    {t('dls_t2_wkts', 'Team 2 Wickets Lost')}
                  </label>
                  <CompactDropdown
                    value={wktsLost}
                    options={[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((w) => ({
                      value: w,
                      label: `${w} ${w === 1 ? t('dls_wicket_word', 'Wicket') : t('wickets', 'Wickets')}`,
                    }))}
                    onChange={(val) => setWktsLost(Number(val))}
                    size="sm"
                    testId="dls-team2-wkts-dropdown"
                  />
                </div>
              </>
            )}

            {/* Team 2 Current Overs & Runs (for Live Par Score or mid-innings interruption) */}
            <div className="space-y-1">
              <label className="font-bold text-[var(--foreground)]">
                {t('dls_t2_bowled', 'Team 2 Overs Bowled So Far')}
              </label>
              <DlsNumberInput
                step="0.1"
                min={0}
                max={revisedOvers}
                allowDecimal
                value={t2Bowled}
                onCommit={setT2Bowled}
                className="w-full bg-[var(--muted)] border border-[var(--input-border)] rounded-xl p-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 font-black text-sm"
              />
            </div>

            <div className="space-y-1">
              <label className="font-bold text-[var(--foreground)]">
                {t('dls_t2_runs', 'Team 2 Current Runs')}
              </label>
              <DlsNumberInput
                min={0}
                value={t2Runs}
                onCommit={setT2Runs}
                className="w-full bg-[var(--muted)] border border-[var(--input-border)] rounded-xl p-2.5 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 font-black text-sm"
              />
            </div>
          </div>

          {/* Quick Reduction Preset Buttons (for 2nd innings) */}
          {calculationMode === '2nd_innings_curtailed' && (
            <div className="space-y-1.5 pt-1">
              <span className="text-sm font-semibold text-[var(--muted-foreground)] block">
                {t('dls_presets', 'Quick Overs Presets:')}
              </span>
              <div className="flex items-center flex-wrap gap-1.5">
                {[5, 8, 10, 12, 15, 18, 20].filter((o) => o <= matchOvers).map((ov) => (
                  <button
                    key={ov}
                    type="button"
                    onClick={() => setRevisedOvers(ov)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                      revisedOvers === ov
                        ? 'bg-blue-600 text-white shadow-xs'
                        : 'bg-[var(--muted)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                    }`}
                  >
                    {ov} {t('dls_ov_suffix', 'ov')}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Professional DLS Disclaimer Note as required by International Standards */}
          <div className="flex items-start gap-2 bg-muted/50 border border-border/60 rounded-xl p-2.5 text-sm text-[var(--muted-foreground)] leading-tight">
            <Info className="w-3.5 h-3.5 shrink-0 text-blue-500 mt-0.5" />
            <span>
              {t('dls_disclaimer', 'This implements the official ICC Duckworth-Lewis Standard Edition model for non-international & club fixtures. Proprietary Professional Edition is licensed separately by the ICC.')}
            </span>
          </div>

          {/* Action Buttons */}
          <div className="flex items-center flex-wrap gap-2 pt-2 border-t border-[var(--border)]">
            <button
              type="button"
              onClick={handleCancel}
              className="flex-1 py-2.5 rounded-xl border border-[var(--border)] bg-[var(--muted)] hover:bg-[var(--border)] font-bold text-xs text-[var(--foreground)] transition-colors active:scale-95"
            >
              {t('cancel', 'Cancel')}
            </button>

            {isDlsApplied && onResetDls && (
              <button
                type="button"
                onClick={handleReset}
                className="py-2.5 px-3 rounded-xl border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 font-extrabold text-xs transition-colors active:scale-95 flex items-center justify-center gap-1.5"
                title={t('dls_reset_title', 'Reset DLS and restore standard match target')}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{t('dls_disable', 'Disable DLS')}</span>
              </button>
            )}

            {onApplyTarget && (
              <button
                type="button"
                onClick={handleApply}
                className="flex-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 font-extrabold text-xs text-white shadow-md shadow-blue-600/30 transition-transform active:scale-95 flex items-center justify-center gap-1.5"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{t('dls_apply', 'Apply to Match')}</span>
              </button>
            )}

            {onConcludeDls && calculationMode === 'live_par_score' && (
              <button
                type="button"
                onClick={() => {
                  // Dead-click fix (2026-12-19): the owner closes
                  // the modal only after the DLS conclusion
                  // persists; closing here first hid failures.
                  onConcludeDls();
                }}
                className="flex-1 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 font-extrabold text-xs text-white shadow-md shadow-rose-600/30 transition-transform active:scale-95 flex items-center justify-center gap-1.5"
              >
                <CloudRain className="w-4 h-4" />
                <span>{t('dls_conclude', 'Conclude via DLS Result')}</span>
              </button>
            )}
          </div>
    </UnifiedModal>
  );
}
