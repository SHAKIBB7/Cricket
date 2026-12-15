'use client';

import { useEffect, useState } from 'react';

/**
 * On-screen keyboard detection (TAIMUR bug report 2026-12-15).
 *
 * The app viewport opts into interactive-widget=resizes-content, so
 * when the keyboard opens the layout viewport shrinks and any
 * fixed bottom-anchored chrome (the floating bottom nav) rides up
 * and floats above the keyboard. The enterprise pattern is to hide
 * bottom chrome while typing and return it on blur.
 *
 * Two signals, either is enough:
 *  1. Focus: a text-entry element (input/textarea/select/
 *     contenteditable) holds focus — covers iOS, where the layout
 *     viewport does not resize but the visual viewport pans.
 *  2. Visual-viewport shrink: height drops well past browser-chrome
 *     collapse from the tallest height seen at this width — covers
 *     cases where focus events are missed (autofocus, programmatic
 *     focus inside sheets) on resizes-content browsers.
 * Both clear on blur / viewport restore, so the nav always returns.
 */

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; type?: string; isContentEditable?: boolean };
  if (el.isContentEditable) return true;
  switch (el.tagName) {
    case 'TEXTAREA':
    case 'SELECT':
      return true;
    case 'INPUT':
      return !NON_TEXT_INPUT_TYPES.has((el.type || 'text').toLowerCase());
    default:
      return false;
  }
}

/** Shrink past this (px) is a keyboard, not collapsing browser chrome. */
export const KEYBOARD_SHRINK_THRESHOLD_PX = 140;

export function isViewportKeyboardShrink(baselineHeight: number, currentHeight: number): boolean {
  if (!baselineHeight || !currentHeight) return false;
  return baselineHeight - currentHeight > KEYBOARD_SHRINK_THRESHOLD_PX;
}

export function useKeyboardOpen(): boolean {
  // Hydration-safe: server and first client render agree (closed);
  // listeners attach post-mount only.
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  useEffect(() => {
    let editableFocused = isEditableTarget(document.activeElement);
    let baselineHeight = 0;
    let baselineWidth = 0;
    let viewportShrunk = false;

    const sync = () => setKeyboardOpen(editableFocused || viewportShrunk);

    const onFocusIn = (e: FocusEvent) => {
      editableFocused = isEditableTarget(e.target);
      sync();
    };
    const onFocusOut = (e: FocusEvent) => {
      // Moving between fields keeps the keyboard (and hidden nav);
      // only a blur to a non-editable target closes it.
      editableFocused = isEditableTarget(e.relatedTarget);
      sync();
    };

    const measureViewport = () => {
      const vv = window.visualViewport;
      const height = Math.round(vv?.height ?? window.innerHeight);
      const width = Math.round(vv?.width ?? window.innerWidth);
      if (width !== baselineWidth) {
        // Rotation / resize: re-baseline so a shorter landscape
        // height is not mistaken for a keyboard.
        baselineWidth = width;
        baselineHeight = height;
        viewportShrunk = false;
      } else if (height > baselineHeight) {
        baselineHeight = height;
        viewportShrunk = false;
      } else {
        viewportShrunk = isViewportKeyboardShrink(baselineHeight, height);
      }
      sync();
    };

    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', measureViewport);
    window.addEventListener('orientationchange', measureViewport);
    measureViewport();
    sync();

    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      vv?.removeEventListener('resize', measureViewport);
      window.removeEventListener('orientationchange', measureViewport);
    };
  }, []);

  return keyboardOpen;
}
