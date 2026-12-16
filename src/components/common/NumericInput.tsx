'use client';

import React, { useState, useEffect, useRef } from 'react';

export interface NumericInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> {
  value: number | string;
  onChange: (value: number | string) => void;
  min?: number;
  max?: number;
  allowZero?: boolean;
  fallback?: number;
  selectOnFocus?: boolean;
}

/**
 * Normalizes leading zeros:
 * - "020" -> "20"
 * - "02" -> "2"
 * - "00" -> "0"
 * - "0" -> "0"
 * - "" -> ""
 */
export function normalizeNumericString(raw: string, allowZero = true): string {
  if (raw === '') return '';
  // E: Bengali (০-৯) and Arabic-Indic digits type as digits —
  // the old strip deleted them, so a BN keyboard could not enter
  // a number at all. Convert to ASCII first; display stays ASCII.
  const ascii = raw.replace(/[০-৯٠-٩]/g, (ch) => {
    const code = ch.charCodeAt(0);
    const digit = code >= 0x09e6 ? code - 0x09e6 : code - 0x0660;
    return String(digit);
  });
  // Keep only digits, capped so Number() can never be Infinity.
  const cleaned = ascii.replace(/[^\d]/g, '').slice(0, 15);
  if (cleaned === '') return '';

  // If allowZero is false and the entire input is "0", or multiple zeros:
  if (!allowZero && /^0+$/.test(cleaned)) {
    return '';
  }

  // Remove leading zeros if followed by other digits (e.g., "020" -> "20", "01" -> "1")
  const stripped = cleaned.replace(/^0+(?=\d)/, '');
  return stripped;
}

export function NumericInput({
  value,
  onChange,
  min,
  max,
  allowZero = false,
  fallback,
  selectOnFocus = true,
  className = '',
  onFocus,
  onBlur,
  ...restProps
}: NumericInputProps) {
  // Local string state to allow natural typing, clearing, and backspacing
  const [displayValue, setDisplayValue] = useState<string>(() => {
    if (value === undefined || value === null || value === '') return '';
    return String(value);
  });

  const isFocusedRef = useRef(false);

  // Sync internal display value when external value changes while NOT focused
  useEffect(() => {
    if (!isFocusedRef.current) {
      if (value === undefined || value === null || value === '') {
        setDisplayValue('');
      } else {
        setDisplayValue(String(value));
      }
    }
  }, [value]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const rawVal = e.target.value;

    // Allow user to completely clear the field while typing
    if (rawVal === '') {
      setDisplayValue('');
      onChange('');
      return;
    }

    // Strip unintended leading zeros (e.g. "020" -> "20", "01" -> "1")
    const normalized = normalizeNumericString(rawVal, allowZero);

    // Bug Hunt 8 T15: display matches the clamped value the
    // parent holds — typing 999 with max 90 showed 999 while
    // the parent (and format pill) said 90 until blur.
    const display =
      max !== undefined && normalized !== '' && Number(normalized) > max
        ? String(max)
        : normalized;
    setDisplayValue(display);

    if (normalized === '') {
      onChange('');
    } else {
      const num = Number(normalized);
      if (Number.isFinite(num)) {
        // E: emit the same max-clamped value the display shows
        // (min still clamps only on blur, for natural typing).
        onChange(max !== undefined ? Math.min(num, max) : num);
      }
    }
  };

  const handleFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    isFocusedRef.current = true;
    if (selectOnFocus) {
      // Auto-select text on focus so typing immediately replaces initial/placeholder value
      e.currentTarget.select();
    }
    if (onFocus) {
      onFocus(e);
    }
  };

  const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    isFocusedRef.current = false;

    let finalVal = displayValue.trim();

    if (finalVal === '') {
      if (fallback !== undefined) {
        finalVal = String(fallback);
      } else if (min !== undefined) {
        finalVal = String(min);
      } else if (allowZero) {
        finalVal = '0';
      }
    } else {
      let num = Number(finalVal);
      if (isNaN(num)) {
        num = fallback !== undefined ? fallback : (min ?? 0);
      }
      if (min !== undefined && num < min) {
        num = min;
      }
      if (max !== undefined && num > max) {
        num = max;
      }
      finalVal = String(num);
    }

    setDisplayValue(finalVal);
    const parsedNum = finalVal === '' ? '' : Number(finalVal);
    onChange(parsedNum);

    if (onBlur) {
      onBlur(e);
    }
  };

  return (
    <input
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      value={displayValue}
      onChange={handleChange}
      onFocus={handleFocus}
      onBlur={handleBlur}
      className={className}
      {...restProps}
    />
  );
}
