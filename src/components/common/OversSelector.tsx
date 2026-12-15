'use client';

import React from 'react';
import { Minus, Plus } from 'lucide-react';
import { NumericInput } from './NumericInput';
import { useLanguage } from '@/context/LanguageContext';
import { formatNameForOvers } from '@/domain/cricket/matchFormat';

export interface OversSelectorProps {
  /** Current overs value (always a valid number; parents own the state). */
  value: number;
  onChange: (overs: number) => void;
  /** Preset pill values. Defaults to the New Match presets. */
  presets?: number[];
  min?: number;
  max?: number;
  /** id for the custom number input (label htmlFor target). */
  id?: string;
  disabled?: boolean;
  /** Localized unit suffix for preset chips, e.g. "ov" / "ওভার". */
  unitLabel?: string;
}

/**
 * Overs selector — TAIMUR's 2026-12-14 pick: Option A pill chips +
 * small Custom box + stepper hybrid (mockup
 * overs-redesign-2026-12-14). Row 1: round preset pills (44px).
 * Row 2: "Custom" label + pill stepper (− input +). A non-preset
 * value highlights the stepper; a preset value highlights its chip.
 * Replaces the old full-width overs box.
 */
export function OversSelector({
  value,
  onChange,
  presets = [5, 6, 10, 20],
  min = 1,
  max = 90,
  id,
  disabled = false,
  unitLabel,
}: OversSelectorProps) {
  const { t } = useLanguage();
  const unit = unitLabel ?? t('newm_ov', 'ov');
  const isCustom = !presets.includes(value);
  const format = formatNameForOvers(value);
  const clamp = (n: number) => Math.min(max, Math.max(min, n));

  return (
    <div className="space-y-2">
      {/* Preset pill chips */}
      <div className="flex items-center gap-2" role="group" aria-label={t('newm_match_overs', 'Match Overs (1 - 90)')}>
        {presets.map((preset) => {
          const selected = value === preset;
          return (
            <button
              key={preset}
              type="button"
              disabled={disabled}
              aria-pressed={selected}
              onClick={() => onChange(preset)}
              className={`flex-1 min-h-[44px] px-3 rounded-full text-caption font-bold border transition-all active:scale-95 disabled:opacity-60 ${
                selected
                  ? 'bg-emerald-700 dark:bg-emerald-500 text-white dark:text-emerald-950 border-emerald-700 dark:border-emerald-500 shadow-elev2'
                  : 'bg-[var(--muted)] text-[var(--muted-foreground)] border-[var(--input-border)] hover:border-emerald-500/40 hover:text-[var(--foreground)] shadow-elev1'
              }`}
            >
              {preset} {unit}
            </button>
          );
        })}
      </div>

      {/* Custom box + stepper */}
      <div className="flex items-center gap-2">
        <span className="text-caption font-semibold text-[var(--muted-foreground)]">
          {t('overs_custom', 'Custom')}
        </span>
        {/* Format-name pill (TAIMUR 2026-12-14, placement A): named
            formats filled, generic T{n} tinted; updates with value. */}
        <span
          data-testid="overs-format-pill"
          data-named={format.named}
          className={`inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full border text-caption font-extrabold whitespace-nowrap ${
            format.named
              ? 'bg-emerald-700 dark:bg-emerald-500 border-emerald-700 dark:border-emerald-500 text-white dark:text-emerald-950'
              : 'bg-emerald-500/15 border-emerald-500/30 text-emerald-800 dark:text-emerald-300'
          }`}
        >
          <span
            aria-hidden="true"
            className={`w-1.5 h-1.5 rounded-full ${
              format.named ? 'bg-white dark:bg-emerald-950' : 'bg-emerald-700 dark:bg-emerald-400'
            }`}
          />
          {format.name}
        </span>
        <div
          className={`ml-auto flex items-center rounded-full border bg-[var(--card)] overflow-hidden transition-shadow ${
            isCustom
              ? 'border-emerald-700 dark:border-emerald-500 ring-2 ring-emerald-500/40'
              : 'border-[var(--input-border)]'
          } ${disabled ? 'opacity-60' : ''}`}
        >
          <button
            type="button"
            disabled={disabled || value <= min}
            aria-label={t('overs_decrease', 'Decrease overs')}
            onClick={() => onChange(clamp(value - 1))}
            className="w-11 min-h-[44px] flex items-center justify-center bg-[var(--muted)] text-emerald-700 dark:text-emerald-400 font-bold active:scale-95 transition-transform disabled:opacity-40"
          >
            <Minus className="w-4 h-4" />
          </button>
          <NumericInput
            id={id}
            min={min}
            max={max}
            fallback={value}
            required
            disabled={disabled}
            value={value}
            onChange={(val) => {
              if (val === '') return; // keep last valid value while clearing
              onChange(clamp(Number(val)));
            }}
            onKeyDown={(e) => {
              // Bug Hunt 8 T14: Enter in the overs box must not
              // submit the surrounding form.
              if (e.key === 'Enter') e.preventDefault();
            }}
            aria-label={t('overs_custom', 'Custom')}
            className="w-14 min-h-[44px] bg-transparent text-center font-black text-body-small focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
          />
          <button
            type="button"
            disabled={disabled || value >= max}
            aria-label={t('overs_increase', 'Increase overs')}
            onClick={() => onChange(clamp(value + 1))}
            className="w-11 min-h-[44px] flex items-center justify-center bg-[var(--muted)] text-emerald-700 dark:text-emerald-400 font-bold active:scale-95 transition-transform disabled:opacity-40"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
