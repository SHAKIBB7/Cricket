import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { AutoGpsLocationService } from '../infrastructure/gps/AutoGpsLocationService';

/**
 * Automatic Auto-GPS (2026-12-15, TAIMUR-approved): New Match open
 * auto-fills the ground when permission is already granted — no
 * prompt on load, silent failure, typed venue never overwritten.
 */
describe('automatic Auto-GPS', () => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => store.clear(),
  });

  afterEach(() => {
    store.clear();
  });

  const stubNav = (permissions: unknown) => {
    vi.stubGlobal('navigator', { geolocation: {}, permissions });
  };

  it('auto-detects when permission already granted', async () => {
    stubNav({ query: vi.fn().mockResolvedValue({ state: 'granted' }) });
    expect(await AutoGpsLocationService.shouldAutoDetect()).toBe(true);
  });

  it('prompt state is a no-op (no prompt on load)', async () => {
    stubNav({ query: vi.fn().mockResolvedValue({ state: 'prompt' }) });
    AutoGpsLocationService.rememberGranted();
    expect(await AutoGpsLocationService.shouldAutoDetect()).toBe(false);
  });

  it('denied is a no-op and clears the remembered grant', async () => {
    stubNav({ query: vi.fn().mockResolvedValue({ state: 'denied' }) });
    AutoGpsLocationService.rememberGranted();
    expect(await AutoGpsLocationService.shouldAutoDetect()).toBe(false);
    expect(AutoGpsLocationService.hasRememberedGrant()).toBe(false);
  });

  it('permissions API unavailable (iOS PWA): remembered grant auto-detects', async () => {
    stubNav({ query: vi.fn().mockRejectedValue(new TypeError('unsupported')) });
    expect(await AutoGpsLocationService.shouldAutoDetect()).toBe(false);
    AutoGpsLocationService.rememberGranted();
    expect(await AutoGpsLocationService.shouldAutoDetect()).toBe(true);
  });

  it('no geolocation → never auto-detects', async () => {
    vi.stubGlobal('navigator', {});
    AutoGpsLocationService.rememberGranted();
    expect(await AutoGpsLocationService.shouldAutoDetect()).toBe(false);
  });

  it('page wires auto path: silent failure + discard on edit', () => {
    const page = readFileSync(
      join(process.cwd(), 'src/app/matches/new/page.tsx'), 'utf8');
    expect(page).toContain('shouldAutoDetect()');
    expect(page).toContain('handleDetectGpsRef.current({ auto: true })');
    expect(page).toContain('if (auto && hasExplicitVenue) return;');
    expect(page).toContain("if (auto) {\n        setGpsStatus('idle');");
    expect(page).toContain('rememberGranted()');
    expect(page).toContain('forgetGranted()');
  });
});
