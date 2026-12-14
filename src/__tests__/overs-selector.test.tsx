// @vitest-environment jsdom
/**
 * Overs selector redesign (2026-12-14, TAIMUR's pick: Option A pill
 * chips + small Custom box + stepper). Pins: preset tap sets value +
 * aria-pressed, stepper ±1 with 1–90 clamp, custom typing sets
 * value, non-preset value highlights the stepper (ring) and no chip,
 * huge full-width overs box is gone.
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

import { OversSelector } from '../components/common/OversSelector';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  container?.remove();
  container = null;
});

function render(initial = 6) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  function Harness() {
    const [value, setValue] = useState(initial);
    return (
      <>
        <OversSelector id="overs-input" value={value} onChange={setValue} />
        <output data-testid="value">{value}</output>
      </>
    );
  }
  act(() => root!.render(<Harness />));
  return container;
}

const value = () => container!.querySelector('output')!.textContent;
const chip = (label: string) =>
  Array.from(container!.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(label)
  )!;
const stepperBtn = (label: string) =>
  container!.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement;
const input = () => container!.querySelector('input') as HTMLInputElement;
const click = (el: HTMLElement) => act(() => el.click());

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

describe('OversSelector (A pill chips + Custom box + stepper)', () => {
  it('preset tap sets value and aria-pressed moves', () => {
    render(6);
    expect(chip('6 ov').getAttribute('aria-pressed')).toBe('true');
    click(chip('20 ov'));
    expect(value()).toBe('20');
    expect(chip('20 ov').getAttribute('aria-pressed')).toBe('true');
    expect(chip('6 ov').getAttribute('aria-pressed')).toBe('false');
  });

  it('stepper steps by 1 into custom state with ring highlight, no chip pressed', () => {
    render(6);
    click(stepperBtn('Increase overs'));
    expect(value()).toBe('7');
    for (const label of ['5 ov', '6 ov', '10 ov', '20 ov']) {
      expect(chip(label).getAttribute('aria-pressed')).toBe('false');
    }
    expect(container!.querySelector('.ring-2')).not.toBeNull();
    click(stepperBtn('Decrease overs'));
    expect(value()).toBe('6');
    expect(chip('6 ov').getAttribute('aria-pressed')).toBe('true');
  });

  it('stepper clamps at 1 and 90', () => {
    render(1);
    expect(stepperBtn('Decrease overs').disabled).toBe(true);
    click(stepperBtn('Decrease overs'));
    expect(value()).toBe('1');
    click(chip('20 ov'));
    for (let i = 0; i < 75; i++) click(stepperBtn('Increase overs'));
    expect(value()).toBe('90');
    expect(stepperBtn('Increase overs').disabled).toBe(true);
  });

  it('typing a custom value sets overs; clearing keeps last valid value', () => {
    render(6);
    type('12');
    expect(value()).toBe('12');
    type('');
    expect(value()).toBe('12');
    type('95');
    expect(value()).toBe('90'); // clamped to max
  });

  it('no huge full-width overs box: input is the small custom box', () => {
    render(6);
    expect(input().className).toContain('w-14');
    expect(input().className).not.toContain('input-field');
    for (const label of ['5 ov', '6 ov', '10 ov', '20 ov']) {
      expect(chip(label).className).toContain('rounded-full');
      expect(chip(label).className).toContain('min-h-[44px]');
    }
  });
});

describe('format-name pill (TAIMUR 2026-12-14, placement A)', () => {
  const pill = () =>
    container!.querySelector('[data-testid="overs-format-pill"]') as HTMLElement;

  it('named formats filled, generic T{n} tinted; updates on preset/stepper/typing', () => {
    render(6);
    expect(pill().textContent).toContain('Powerplay');
    expect(pill().dataset.named).toBe('true');
    expect(pill().className).toContain('bg-emerald-700');
    click(chip('20 ov'));
    expect(pill().textContent).toContain('T20');
    expect(pill().dataset.named).toBe('true');
    click(stepperBtn('Decrease overs')); // 19 generic
    expect(pill().textContent).toContain('T19');
    expect(pill().dataset.named).toBe('false');
    expect(pill().className).toContain('bg-emerald-500/15');
    type('15');
    expect(pill().textContent).toContain('Super Ninety');
    expect(pill().dataset.named).toBe('true');
    type('50');
    expect(pill().textContent).toContain('ODI');
    type('12');
    expect(pill().textContent).toContain('T12');
    expect(pill().dataset.named).toBe('false');
  });
});
