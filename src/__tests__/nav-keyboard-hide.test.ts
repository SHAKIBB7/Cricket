/**
 * TAIMUR bug report 2026-12-15: tapping an input box made the floating
 * bottom nav jump up above the on-screen keyboard. Cause: the app
 * viewport opts into interactive-widget=resizes-content, so the layout
 * viewport shrinks and the fixed bottom nav rides up with it.
 * Enterprise pattern: hide the nav while the keyboard is open, return
 * it smoothly on blur / keyboard close.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { isEditableTarget, isViewportKeyboardShrink } from '../hooks/useKeyboardOpen';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const el = (tagName: string, extra: Record<string, unknown> = {}) =>
  ({ tagName, ...extra }) as unknown as EventTarget;

describe('nav hides while the on-screen keyboard is open', () => {
  it('text-entry elements count as keyboard-opening', () => {
    expect(isEditableTarget(el('INPUT', { type: 'text' }))).toBe(true);
    expect(isEditableTarget(el('INPUT', { type: 'search' }))).toBe(true);
    expect(isEditableTarget(el('INPUT', { type: 'number' }))).toBe(true);
    expect(isEditableTarget(el('INPUT', {}))).toBe(true); // default type=text
    expect(isEditableTarget(el('TEXTAREA'))).toBe(true);
    expect(isEditableTarget(el('SELECT'))).toBe(true);
    expect(isEditableTarget(el('DIV', { isContentEditable: true }))).toBe(true);
  });

  it('non-text controls and plain elements do not hide the nav', () => {
    expect(isEditableTarget(el('INPUT', { type: 'checkbox' }))).toBe(false);
    expect(isEditableTarget(el('INPUT', { type: 'radio' }))).toBe(false);
    expect(isEditableTarget(el('INPUT', { type: 'button' }))).toBe(false);
    expect(isEditableTarget(el('INPUT', { type: 'range' }))).toBe(false);
    expect(isEditableTarget(el('BUTTON'))).toBe(false);
    expect(isEditableTarget(el('DIV', { isContentEditable: false }))).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });

  it('visual-viewport shrink beyond browser chrome counts as keyboard', () => {
    expect(isViewportKeyboardShrink(852, 852)).toBe(false);
    expect(isViewportKeyboardShrink(852, 800)).toBe(false); // chrome collapse
    expect(isViewportKeyboardShrink(852, 520)).toBe(true); // keyboard
    expect(isViewportKeyboardShrink(0, 520)).toBe(false); // no baseline yet
  });

  it('bottom nav slides away + inert while keyboard open, returns on close', () => {
    const nav = read('src/components/navigation/CricketBottomNavigation.tsx');
    expect(nav).toContain('useKeyboardOpen');
    expect(nav).toContain('translate-y-[140%]');
    expect(nav).toContain('opacity-0');
    expect(nav).toContain('invisible');
    expect(nav).toContain('motion-reduce:transition-none');
    // safe-area bottom offset and swipe/haptics contract preserved
    expect(nav).toContain('env(safe-area-inset-bottom');
    expect(nav).toContain('handleTouchEnd');
    expect(nav).toContain('cricket-nav-active-pill');
  });

  it('hook listens app-wide and starts closed (hydration-safe)', () => {
    const hook = read('src/hooks/useKeyboardOpen.ts');
    expect(hook).toContain('useState(false)');
    expect(hook).toContain("'focusin'");
    expect(hook).toContain("'focusout'");
    expect(hook).toContain('visualViewport');
  });
});
