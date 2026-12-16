'use client';

import React, { useState, useRef, useEffect, useId, useMemo } from 'react';
import { ChevronDown, Check, Search, X } from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { EASINGS } from '@/lib/animations';
import { useLanguage } from '@/context/LanguageContext';

export interface CompactDropdownOption<T = string | number> {
  value: T;
  label: string;
  icon?: React.ReactNode;
  sublabel?: string;
  badge?: string;
  badgeColor?: string;
  disabled?: boolean;
}

export interface CompactDropdownProps<T = string | number> {
  id?: string;
  label?: React.ReactNode;
  value: T;
  options: (CompactDropdownOption<T> | string | number)[];
  onChange: (value: T) => void;
  placeholder?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  disabled?: boolean;
  icon?: React.ReactNode;
  rightAction?: React.ReactNode;
  allowCustomInput?: boolean;
  onInputChange?: (value: string) => void;
  inputPlaceholder?: string;
  className?: string;
  buttonClassName?: string;
  dropdownClassName?: string;
  size?: 'sm' | 'md' | 'lg';
  menuPlacement?: 'bottom' | 'top' | 'auto';
  emptyMessage?: string;
  name?: string;
  required?: boolean;
  error?: string;
  helperText?: string;
  autoCloseOnSelect?: boolean;
  testId?: string;
  inFlow?: boolean;
  disableInternalScroll?: boolean;
  maxListHeight?: string;
  /**
   * Elevation treatment (default true — project-wide rollout; this prop
   * is now an opt-OUT). When true, the trigger box rests on the Level 1
   * elevation token (shadow-elev1 instead of shadow-2xs) and the open
   * menu panel floats at Level 3 (shadow-elev3 instead of shadow-xl).
   * Pass elevated={false} only where the legacy flat treatment is
   * deliberately wanted. First adopted by the New Match screen.
   */
  elevated?: boolean;
}

/**
 * Normalizes options into standard CompactDropdownOption format.
 */
function normalizeOptions<T = string | number>(
  rawOptions: (CompactDropdownOption<T> | string | number)[]
): CompactDropdownOption<T>[] {
  return rawOptions.map((opt) => {
    if (typeof opt === 'string' || typeof opt === 'number') {
      return {
        value: opt as unknown as T,
        label: String(opt),
      };
    }
    return opt;
  });
}

/**
 * Premium Compact Dropdown Component
 * Refined full-width box with rotating right-side chevron, searchable panel,
 * smooth animations, single-tap selection, click-outside dismissal, and accessible keyboard navigation.
 */
export function CompactDropdown<T = string | number>({
  id: explicitId,
  label,
  value,
  options: rawOptions,
  onChange,
  placeholder = 'Select option...',
  searchable,
  searchPlaceholder = 'Search...',
  disabled = false,
  icon,
  rightAction,
  allowCustomInput = false,
  onInputChange,
  inputPlaceholder,
  className = '',
  buttonClassName = '',
  dropdownClassName = '',
  size = 'md',
  menuPlacement = 'auto',
  emptyMessage = 'No matching options found',
  name,
  required = false,
  error,
  helperText,
  autoCloseOnSelect = true,
  testId,
  inFlow = false,
  disableInternalScroll = false,
  maxListHeight,
  elevated = true,
}: CompactDropdownProps<T>) {
  const { t } = useLanguage();
  const generatedId = useId();
  const id = explicitId || generatedId;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  // Scroll detection refs to prevent accidental selection during touch dragging
  const isScrollingListRef = useRef(false);
  const listTouchStartYRef = useRef(0);
  const listTouchStartXRef = useRef(0);
  const listScrollTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const listMaxDriftRef = useRef(0);

  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  // Combobox (allowCustomInput) filter: the typed text IS the search.
  // Chevron-open resets it to '' (full list); typing sets it to the
  // typed value. Select-only mode keeps the panel search box instead.
  const [filterQuery, setFilterQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState<number>(-1);
  const [placement, setPlacement] = useState<'top' | 'bottom'>('bottom');

  const normalizedOptions = useMemo(() => normalizeOptions(rawOptions), [rawOptions]);

  // Determine if search should be enabled (explicitly requested or list length > 6)
  const isSearchEnabled = searchable ?? normalizedOptions.length > 6;

  // Filter options based on search query
  const filteredOptions = useMemo(() => {
    const activeQuery = allowCustomInput ? filterQuery : searchQuery;
    if (!activeQuery.trim()) return normalizedOptions;
    const q = activeQuery.toLowerCase().trim();
    return normalizedOptions.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        (opt.sublabel && opt.sublabel.toLowerCase().includes(q))
    );
  }, [normalizedOptions, searchQuery, filterQuery, allowCustomInput]);

  const panelVisible =
    isOpen &&
    !(allowCustomInput && filterQuery.trim() !== '' && filteredOptions.length === 0);

  // Find currently selected option
  const selectedOption = useMemo(() => {
    return normalizedOptions.find(
      (opt) => String(opt.value).toLowerCase() === String(value).toLowerCase()
    );
  }, [normalizedOptions, value]);

  // Handle click outside to close dropdown (safely distinguishing taps from scrolls)
  useEffect(() => {
    if (!isOpen) return;

    let touchMoved = false;
    let startX = 0;
    let startY = 0;

    function handleTouchStart(e: TouchEvent) {
      if (e.touches.length === 1) {
        touchMoved = false;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
      }
    }

    function handleTouchMove(e: TouchEvent) {
      if (e.touches.length === 1) {
        const dx = Math.abs(e.touches[0].clientX - startX);
        const dy = Math.abs(e.touches[0].clientY - startY);
        if (dx > 8 || dy > 8) {
          touchMoved = true;
        }
      }
    }

    function handleTouchEnd(event: TouchEvent) {
      // Do not dismiss if the touch was part of a swipe or scroll gesture
      if (touchMoved) return;
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
        setSearchQuery('');
        setFilterQuery('');
        setHighlightedIndex(-1);
      }
    }

    function handleMouseDown(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
        setSearchQuery('');
        setFilterQuery('');
        setHighlightedIndex(-1);
      }
    }

    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('touchstart', handleTouchStart, { passive: true });
    document.addEventListener('touchmove', handleTouchMove, { passive: true });
    document.addEventListener('touchend', handleTouchEnd, { passive: true });
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('touchstart', handleTouchStart);
      document.removeEventListener('touchmove', handleTouchMove);
      document.removeEventListener('touchend', handleTouchEnd);
    };
  }, [isOpen]);

  // Compute smart vertical placement (auto flip to top if near bottom of screen)
  useEffect(() => {
    if (!isOpen || inFlow || menuPlacement !== 'auto' || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceNeeded = 260; // Approximate dropdown height

    if (spaceBelow < spaceNeeded && rect.top > spaceNeeded) {
      setPlacement('top');
    } else {
      setPlacement('bottom');
    }
  }, [isOpen, inFlow, menuPlacement]);

  // Focus search input when dropdown opens
  useEffect(() => {
    if (isOpen && isSearchEnabled && !allowCustomInput) {
      const timer = setTimeout(() => {
        searchInputRef.current?.focus();
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [isOpen, isSearchEnabled, allowCustomInput]);

  // Bug Hunt 8 W5: closing a select-only dropdown returns
  // focus to its trigger (the search input unmounts with the
  // panel and focus was lost to <body>).
  const closeDropdown = (restoreFocus = false) => {
    setIsOpen(false);
    setSearchQuery('');
    setFilterQuery('');
    setHighlightedIndex(-1);
    if (restoreFocus && !allowCustomInput) {
      requestAnimationFrame(() => triggerRef.current?.focus());
    }
  };

  const toggleDropdown = (e?: React.MouseEvent) => {
    if (e) {
      e.stopPropagation();
    }
    if (disabled) return;
    // Bug Hunt 8 T13: in the no-match state isOpen is true but
    // the panel is hidden — the chevron's first tap used to
    // "close" the invisible panel (dead tap). Treat it as open:
    // clear the filter so the full list shows.
    if (!isOpen || !panelVisible) {
      setIsOpen(true);
      setSearchQuery('');
      setFilterQuery('');
      // Highlight currently selected option (skip disabled)
      const currentIdx = normalizedOptions.findIndex(
        (o) =>
          !o.disabled &&
          String(o.value).toLowerCase() === String(value).toLowerCase()
      );
      setHighlightedIndex(
        currentIdx >= 0
          ? currentIdx
          : normalizedOptions.findIndex((o) => !o.disabled),
      );
    } else {
      closeDropdown();
    }
  };

  useEffect(() => {
    return () => {
      if (listScrollTimeoutRef.current) {
        clearTimeout(listScrollTimeoutRef.current);
      }
    };
  }, []);

  const handleListTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      isScrollingListRef.current = false;
      listMaxDriftRef.current = 0;
      listTouchStartYRef.current = e.touches[0].clientY;
      listTouchStartXRef.current = e.touches[0].clientX;
    }
  };

  const handleListTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      const dy = Math.abs(e.touches[0].clientY - listTouchStartYRef.current);
      const dx = Math.abs(e.touches[0].clientX - listTouchStartXRef.current);
      listMaxDriftRef.current = Math.max(listMaxDriftRef.current, dx, dy);
      if (dy > 12 || dx > 12) {
        isScrollingListRef.current = true;
      }
    }
  };

  const handleListTouchEnd = () => {
    // A tap with small natural drift must still select: reset the
    // guard synchronously so the click that follows is not eaten.
    if (listMaxDriftRef.current <= 12) {
      isScrollingListRef.current = false;
    }
    listMaxDriftRef.current = 0;
    if (isScrollingListRef.current) {
      if (listScrollTimeoutRef.current) {
        clearTimeout(listScrollTimeoutRef.current);
      }
      listScrollTimeoutRef.current = setTimeout(() => {
        isScrollingListRef.current = false;
      }, 120);
    }
  };

  const handleSelect = (option: CompactDropdownOption<T>, e?: React.MouseEvent) => {
    if (e) {
      e.stopPropagation();
    }
    // Ignore accidental selection triggered while scrolling the options list
    if (!disableInternalScroll && isScrollingListRef.current) {
      return;
    }
    if (option.disabled) return;
    // Bug Hunt 8 T5: onInputChange FIRST, onChange last — a
    // parent that clears the input on select (tournament team
    // picker) must win; the old order refilled the cleared box.
    if (onInputChange) {
      onInputChange(option.label);
    }
    onChange(option.value);
    if (autoCloseOnSelect) {
      closeDropdown(true);
    }
  };

  // E: keep the keyboard-highlighted option visible in a long
  // list (block:'nearest' is a no-op when already visible, so
  // mouse hover does not jump the list).
  useEffect(() => {
    if (!panelVisible || highlightedIndex < 0) return;
    const el = document.getElementById(`${id}-option-${highlightedIndex}`);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [panelVisible, highlightedIndex, id]);

  // Keyboard navigation — WAI-ARIA combobox pattern.
  // Custom-input mode: Space/Enter type/confirm, never hijacked to
  // open; ArrowDown opens; Enter selects the highlighted match or
  // confirms the typed value. Select-only mode keeps button
  // semantics (Enter/Space/Arrows open).
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;

    if (!panelVisible) {
      if (allowCustomInput) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          setFilterQuery('');
          setIsOpen(true);
          const currentIdx = normalizedOptions.findIndex(
            (o) => String(o.value).toLowerCase() === String(value).toLowerCase()
          );
          setHighlightedIndex(currentIdx >= 0 ? currentIdx : normalizedOptions.length > 0 ? 0 : -1);
        } else if (e.key === 'Enter') {
          // Confirm the typed value; never submit the form by surprise.
          e.preventDefault();
          setIsOpen(false);
          setFilterQuery('');
          setHighlightedIndex(-1);
          onChange(value);
        }
        // Space and every other key type normally.
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setIsOpen(true);
        setHighlightedIndex(filteredOptions.length > 0 ? 0 : -1);
      }
      return;
    }

    switch (e.key) {
      case 'Escape':
        e.preventDefault();
        closeDropdown(true);
        break;
      case 'ArrowDown': {
        e.preventDefault();
        // Bug Hunt 8 T13: keyboard highlight skips disabled.
        if (filteredOptions.length === 0) break;
        if (filteredOptions.length === 0) break;
        setHighlightedIndex((prev) => {
          for (let step = 1; step <= filteredOptions.length; step++) {
            const idx = (prev + step) % filteredOptions.length;
            if (!filteredOptions[idx]?.disabled) return idx;
          }
          return prev;
        });
        break;
      }
      case 'ArrowUp': {
        e.preventDefault();
        setHighlightedIndex((prev) => {
          for (let step = 1; step <= filteredOptions.length; step++) {
            const idx =
              ((prev - step) % filteredOptions.length + filteredOptions.length) %
              filteredOptions.length;
            if (!filteredOptions[idx]?.disabled) return idx;
          }
          return prev;
        });
        break;
      }
      case 'Enter':
        e.preventDefault();
        if (highlightedIndex >= 0 && highlightedIndex < filteredOptions.length) {
          handleSelect(filteredOptions[highlightedIndex]);
        } else if (allowCustomInput) {
          setIsOpen(false);
          setFilterQuery('');
          setHighlightedIndex(-1);
          onChange(value);
        }
        break;
      case 'Tab':
        setIsOpen(false);
        setFilterQuery('');
        break;
    }
  };

  // Size styling tokens
  const sizeStyles = {
    sm: 'min-h-[36px] py-1.5 px-3 text-caption',
    md: 'min-h-[42px] sm:min-h-[44px] py-2 px-3.5 text-body-small',
    lg: 'min-h-[48px] py-2.5 px-4 text-body',
  };

  const currentDisplayLabel = allowCustomInput
    ? String(value ?? '')
    : selectedOption?.label || (value ? String(value) : '');

  return (
    <div
      ref={containerRef}
      className={`w-full relative flex flex-col ${className}`}
      onKeyDown={handleKeyDown}
      data-testid={testId || 'compact-dropdown-container'}
    >
      {/* Optional Label */}
      {label && (
        <label
          htmlFor={id}
          className="font-semibold text-caption block mb-1 text-[var(--foreground)]"
        >
          {label}
        </label>
      )}

      {/* Main Trigger Box */}
      <div
        className={`w-full relative rounded-xl border transition-all duration-150 flex items-center justify-between gap-2 ${elevated ? 'shadow-elev1' : 'shadow-2xs'} ${
          error
            ? 'border-red-500 bg-red-500/5 focus-within:ring-2 focus-within:ring-red-500/20'
            : isOpen
            ? 'border-emerald-500 ring-2 ring-emerald-500/40 bg-[var(--card)]'
            : 'border-[var(--input-border)] bg-[var(--card)] hover:border-emerald-500/50 focus-within:border-emerald-500 focus-within:ring-2 focus-within:ring-emerald-500/40'
        } ${disabled ? 'opacity-55 cursor-not-allowed bg-muted/50' : ''} ${sizeStyles[size]} ${buttonClassName}`}
      >
        {/* Leading Icon / Badge */}
        {icon && (
          <div className="shrink-0 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
            {icon}
          </div>
        )}

        {/* Input / Display Field */}
        {allowCustomInput ? (
          <input
            id={id}
            ref={inputRef}
            name={name}
            type="text"
            required={required}
            disabled={disabled}
            value={value !== undefined && value !== null ? String(value) : ''}
            onChange={(e) => {
              const typed = e.target.value;
              // Typing is not selection: when the parent separates
              // the two (onInputChange), onChange fires only on
              // select/confirm. Value-setter parents without
              // onInputChange keep receiving typed text via onChange.
              if (onInputChange) onInputChange(typed);
              else onChange(typed as unknown as T);
              setFilterQuery(typed);
              setHighlightedIndex(-1);
              if (normalizedOptions.length > 0) setIsOpen(true);
            }}
            placeholder={inputPlaceholder || placeholder}
            aria-label={inputPlaceholder || placeholder}
            role="combobox"
            aria-expanded={panelVisible}
            aria-controls={`${id}-menu`}
            aria-autocomplete="list"
            aria-activedescendant={
              panelVisible && highlightedIndex >= 0
                ? `${id}-option-${highlightedIndex}`
                : undefined
            }
            autoComplete="off"
            className="flex-1 min-w-0 bg-transparent font-bold text-[var(--foreground)] focus:outline-none rounded placeholder:text-[var(--muted-foreground)] placeholder:font-normal"
            onClick={(e) => e.stopPropagation()}
          />
        ) : (
          <button
            ref={triggerRef}
            id={id}
            type="button"
            role="combobox"
            aria-expanded={isOpen}
            aria-haspopup="listbox"
            aria-controls={`${id}-menu`}
            aria-activedescendant={
              panelVisible && highlightedIndex >= 0
                ? `${id}-option-${highlightedIndex}`
                : undefined
            }
            disabled={disabled}
            onClick={toggleDropdown}
            className="flex-1 min-w-0 flex items-center gap-2 text-left bg-transparent border-0 p-0 m-0 focus:outline-none rounded cursor-pointer"
          >
            {selectedOption?.icon && (
              <span className="shrink-0">{selectedOption.icon}</span>
            )}
            <span
              className={`truncate font-bold ${
                currentDisplayLabel
                  ? 'text-[var(--foreground)]'
                  : 'text-[var(--muted-foreground)] font-normal'
              }`}
            >
              {currentDisplayLabel || placeholder}
            </span>
            {selectedOption?.badge && (
              <span
                className={`ml-1 text-xs font-extrabold uppercase px-1.5 py-0.5 rounded-full shrink-0 ${
                  selectedOption.badgeColor || 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                }`}
              >
                {selectedOption.badge}
              </span>
            )}
          </button>
        )}

        {/* Right Action + Chevron Button */}
        <div className="flex items-center gap-1 shrink-0">
          {rightAction}

          {/* Clean Dropdown Chevron Trigger Button */}
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled}
            onClick={toggleDropdown}
            aria-label={isOpen ? 'Close menu' : 'Open options menu'}
            className="w-11 h-11 -my-2 -mr-2.5 flex items-center justify-center rounded-lg hover:bg-[var(--muted)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] active:scale-95 transition-all focus:outline-none cursor-pointer"
            title={isOpen ? 'Close options' : 'Show all options'}
          >
            <ChevronDown
              className={`w-4 h-4 transition-transform duration-200 stroke-[2.2] ${
                isOpen ? 'rotate-180 text-emerald-600 dark:text-emerald-400' : ''
              }`}
            />
          </button>
        </div>
      </div>

      {/* Helper text / error */}
      {error ? (
        <span className="text-sm text-red-500 font-medium mt-1 ml-1">{error}</span>
      ) : helperText ? (
        <span className="text-sm text-[var(--muted-foreground)] mt-1 ml-1">{helperText}</span>
      ) : null}

      {/* Dropdown Menu Panel with Framer Motion */}
      <AnimatePresence>
        {panelVisible && (
          <motion.div
            id={`${id}-menu`}
            role="listbox"
            initial={{ opacity: 0, y: inFlow ? -4 : (placement === 'top' ? 4 : -4), scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: inFlow ? -4 : (placement === 'top' ? 4 : -4), scale: 0.98 }}
            transition={{ duration: 0.18, ease: EASINGS.easeOut }}
            className={`${
              inFlow
                ? 'relative z-20 w-full mt-1.5'
                : `absolute left-0 right-0 z-50 w-full min-w-[200px] ${
                    placement === 'top' ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
                  }`
            } bg-[var(--card)] border border-[var(--border)] rounded-xl ${elevated ? 'shadow-elev3' : 'shadow-xl'} overflow-hidden backdrop-blur-md ${dropdownClassName}`}
          >
            {/* Optional Search Filter Field */}
            {isSearchEnabled && !allowCustomInput && (
              <div className="p-2 border-b border-border/70 bg-muted/40 flex items-center gap-2">
                <Search className="w-3.5 h-3.5 text-[var(--muted-foreground)] shrink-0 ml-1" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setHighlightedIndex(-1);
                  }}
                  placeholder={searchPlaceholder}
                  aria-label={searchPlaceholder}
                  autoComplete="off"
                  className="w-full bg-transparent text-caption font-medium text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none rounded"
                  onClick={(e) => e.stopPropagation()}
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label={t('clear_search', 'Clear search')}
                    className="p-1 hover:bg-[var(--muted)] rounded text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            )}

            {/* Options List */}
            <div
              ref={listRef}
              {...(!disableInternalScroll
                ? {
                    onTouchStart: handleListTouchStart,
                    onTouchMove: (e: React.TouchEvent) => {
                      e.stopPropagation();
                      handleListTouchMove(e);
                    },
                    onTouchEnd: handleListTouchEnd,
                    onWheel: (e: React.WheelEvent) => e.stopPropagation(),
                  }
                : {})}
              className={`${
                disableInternalScroll
                  ? 'overflow-visible py-1 divide-y divide-border/20 text-body-small'
                  : `${maxListHeight || 'max-h-56 sm:max-h-64'} overflow-y-auto overscroll-contain py-1 divide-y divide-border/20 text-body-small touch-pan-y`
              }`}
              style={
                !disableInternalScroll
                  ? {
                      WebkitOverflowScrolling: 'touch',
                      overscrollBehaviorY: 'contain',
                      touchAction: 'pan-y',
                    }
                  : undefined
              }
            >
              {filteredOptions.length === 0 ? (
                <div className="py-4 px-3 text-center text-caption text-[var(--muted-foreground)]">
                  {emptyMessage}
                </div>
              ) : (
                filteredOptions.map((option, index) => {
                  const isSelected =
                    String(option.value).toLowerCase() === String(value).toLowerCase();
                  const isHighlighted = highlightedIndex === index;

                  return (
                    <button
                      key={String(option.value) + index}
                      id={`${id}-option-${index}`}
                      type="button"
                      tabIndex={-1}
                      role="option"
                      aria-selected={isSelected}
                      disabled={option.disabled}
                      onMouseDown={(e) => {
                        if (allowCustomInput) e.preventDefault();
                      }}
                      onClick={(e) => handleSelect(option, e)}
                      onMouseEnter={() => { if (!option.disabled) setHighlightedIndex(index); }}
                      className={`w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-2.5 transition-colors cursor-pointer min-h-[40px] ${
                        option.disabled
                          ? 'opacity-40 cursor-not-allowed bg-muted/20'
                          : isSelected
                          ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 font-extrabold'
                          : isHighlighted
                          ? 'bg-[var(--muted)] text-[var(--foreground)]'
                          : 'text-[var(--foreground)] hover:bg-muted/60'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        {option.icon && (
                          <span className="shrink-0 text-emerald-600 dark:text-emerald-400">
                            {option.icon}
                          </span>
                        )}
                        <div className="min-w-0 flex-1">
                          <span className="block truncate font-bold text-body-small leading-tight">
                            {option.label}
                          </span>
                          {option.sublabel && (
                            <span className="block truncate text-sm text-[var(--muted-foreground)] font-normal mt-0.5">
                              {option.sublabel}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {option.badge && (
                          <span
                            className={`text-xs font-extrabold uppercase px-1.5 py-0.5 rounded-full ${
                              option.badgeColor ||
                              'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            }`}
                          >
                            {option.badge}
                          </span>
                        )}
                        {isSelected && (
                          <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 stroke-[2.5]" />
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
