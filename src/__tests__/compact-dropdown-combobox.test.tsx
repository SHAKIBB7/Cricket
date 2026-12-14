// @vitest-environment jsdom
/**
 * Combobox fix (2026-12-14, TAIMUR's report) — CompactDropdown in
 * allowCustomInput mode is a true single-field WAI-ARIA combobox:
 * tap/focus does not open, typing filters, zero matches auto-hide,
 * tick-row tap closes and dismissal sticks, Space types, Enter
 * confirms typed value, typing never fires selection onChange when
 * the parent separates onInputChange (tournament picker pin), and
 * select-only mode is unchanged.
 */
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/context/LanguageContext', () => ({
  useLanguage: () => ({
    t: (_key: string, fallback: string) => fallback,
    language: 'en' as const,
  }),
}));

import { CompactDropdown } from '../components/common/CompactDropdown';

const TEAMS = ['HUNGRY XI', 'PASASH', 'SULTANPUR'];

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  container?.remove();
  container = null;
});

function render(node: React.ReactNode) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(node as React.ReactElement));
  return container;
}

function input(): HTMLInputElement {
  return container!.querySelector('input')!;
}
function options(): HTMLElement[] {
  return Array.from(container!.querySelectorAll('[role="option"]'));
}
function panel(): HTMLElement | null {
  return container!.querySelector('[role="listbox"]');
}
function expectClosed() {
  // Exit animation keeps the panel in DOM briefly; aria-expanded is
  // the authoritative closed state.
  const el = container!.querySelector('[aria-expanded]')!;
  expect(el.getAttribute('aria-expanded')).toBe('false');
}
function chevron(): HTMLButtonElement {
  return container!.querySelector('button[aria-label*="menu"]')!;
}

function type(text: string) {
  const el = input();
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value'
  )!.set!;
  act(() => {
    setter.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function key(k: string) {
  act(() => {
    input().dispatchEvent(
      new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })
    );
  });
}

/** Value-setter parent (New Match style): only onChange. */
function TeamField({ onChange }: { onChange?: (v: string) => void }) {
  const [value, setValue] = useState('');
  return (
    <CompactDropdown
      value={value}
      options={TEAMS}
      onChange={(v) => {
        setValue(String(v));
        onChange?.(String(v));
      }}
      allowCustomInput
      placeholder="HOME TEAM"
      testId="team"
    />
  );
}

describe('combobox: open triggers', () => {
  it('focus/tap on the input does NOT open the panel', () => {
    render(<TeamField />);
    act(() => input().focus());
    act(() => input().click());
    expect(panel()).toBeNull();
    expect(input().getAttribute('aria-expanded')).toBe('false');
    expect(input().getAttribute('role')).toBe('combobox');
  });

  it('chevron opens the full list; chevron again closes and stays closed on refocus', () => {
    render(<TeamField />);
    act(() => chevron().click());
    expect(options()).toHaveLength(3);
    act(() => chevron().click());
    expectClosed();
    act(() => input().focus());
    expectClosed();
  });

  it('ArrowDown opens the full list', () => {
    render(<TeamField />);
    act(() => input().focus());
    key('ArrowDown');
    expect(options()).toHaveLength(3);
  });
});

describe('combobox: typing filters', () => {
  it('typing filters options by typed text', () => {
    render(<TeamField />);
    act(() => input().focus());
    type('hun');
    expect(options().map((o) => o.textContent)).toEqual([
      expect.stringContaining('HUNGRY XI'),
    ]);
  });

  it('zero matches auto-hides the panel; typed value stands', () => {
    render(<TeamField />);
    act(() => input().focus());
    type('zzz');
    expect(panel()).toBeNull();
    expect(input().value).toBe('zzz');
  });

  it('no panel search box in custom mode (input is the search, no focus steal)', () => {
    render(<TeamField />);
    act(() => input().focus());
    type('pa');
    expect(container!.querySelectorAll('input')).toHaveLength(1);
    expect(document.activeElement).toBe(input());
  });

  it('custom name with space is retained (space not hijacked)', () => {
    render(<TeamField />);
    act(() => input().focus());
    type('HUNGRY XI');
    key(' ');
    expect(input().value).toBe('HUNGRY XI');
    type('HUNGRY XI A');
    expect(input().value).toBe('HUNGRY XI A');
  });
});

describe('combobox: selection & dismissal', () => {
  it('tick/selected-row tap closes and dismissal sticks', () => {
    render(<TeamField />);
    type('HUNGRY XI');
    expect(options()).toHaveLength(1);
    act(() => options()[0].click());
    expectClosed();
    expect(input().value).toBe('HUNGRY XI');
    act(() => input().focus());
    expectClosed();
  });

  it('row tap with small touch drift still selects (scroll guard tap-through)', () => {
    const onChange = vi.fn();
    render(<TeamField onChange={onChange} />);
    act(() => chevron().click());
    const row = options()[1];
    const touchEvent = (type: string, x: number, y: number) => {
      const ev = new Event(type, { bubbles: true }) as any;
      ev.touches = type === 'touchend' ? [] : [{ clientX: x, clientY: y }];
      return ev;
    };
    act(() => {
      row.dispatchEvent(touchEvent('touchstart', 50, 50));
      row.dispatchEvent(touchEvent('touchmove', 54, 58));
      row.dispatchEvent(touchEvent('touchend', 54, 58));
    });
    act(() => row.click());
    expect(input().value).toBe('PASASH');
    expectClosed();
  });

  it('Escape closes; outside mousedown closes', () => {
    render(<TeamField />);
    act(() => chevron().click());
    expect(panel()).not.toBeNull();
    key('Escape');
    expectClosed();
    act(() => chevron().click());
    expect(panel()).not.toBeNull();
    act(() => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expectClosed();
  });

  it('Enter confirms typed value without selecting a match', () => {
    const onChange = vi.fn();
    render(<TeamField onChange={onChange} />);
    type('NEW TEAM');
    expect(panel()).toBeNull(); // zero matches auto-hidden
    key('Enter');
    expect(input().value).toBe('NEW TEAM');
    expect(onChange).toHaveBeenLastCalledWith('NEW TEAM');
  });

  it('ArrowDown + Enter selects the highlighted match', () => {
    render(<TeamField />);
    type('pa');
    key('ArrowDown');
    key('Enter');
    expect(input().value).toBe('PASASH');
    expectClosed();
  });
});

describe('combobox: typing vs selection separation (tournament picker)', () => {
  it('typing fires only onInputChange; selection fires onChange once', () => {
    const onChange = vi.fn();
    function Picker() {
      const [value, setValue] = useState('');
      return (
        <CompactDropdown
          value={value}
          options={TEAMS}
          onChange={(v) => {
            onChange(String(v));
            setValue('');
          }}
          onInputChange={setValue}
          allowCustomInput
          placeholder="Type or pick team"
        />
      );
    }
    render(<Picker />);
    type('H');
    type('HU');
    type('HUN');
    expect(onChange).not.toHaveBeenCalled();
    expect(options()).toHaveLength(1);
    act(() => options()[0].click());
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('HUNGRY XI');
  });
});

describe('select-only mode unchanged', () => {
  it('button opens, panel search filters, select closes', () => {
    const onChange = vi.fn();
    function SelectOnly() {
      const [value, setValue] = useState('');
      return (
        <CompactDropdown
          value={value}
          options={Array.from({ length: 9 }, (_, i) => `Player ${i + 1}`)}
          onChange={(v) => {
            setValue(String(v));
            onChange(String(v));
          }}
          placeholder="Pick player"
        />
      );
    }
    render(<SelectOnly />);
    const trigger = container!.querySelector('button[role="combobox"]')!;
    act(() => (trigger as HTMLButtonElement).click());
    expect(options()).toHaveLength(9);
    const search = container!.querySelector(
      'input[aria-label="Search..."]'
    ) as HTMLInputElement;
    expect(search).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!;
    act(() => {
      setter.call(search, 'Player 3');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(options()).toHaveLength(1);
    act(() => options()[0].click());
    expect(onChange).toHaveBeenCalledWith('Player 3');
    expectClosed();
  });
});
