/**
 * Phase 0.1 (international programme) — App Check client wiring.
 *
 * Hermetic: the Firebase app module and the firebase/app-check SDK
 * are both mocked, so no real Firebase app is ever initialised.
 * Each test reloads appCheck.ts fresh (vi.resetModules) because the
 * module carries a one-shot initialisation flag.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { initializeAppCheckMock, fakeApp } = vi.hoisted(() => ({
  initializeAppCheckMock: vi.fn(),
  fakeApp: { name: '[DEFAULT]', options: {} },
}));

vi.mock('firebase/app-check', () => ({
  initializeAppCheck: initializeAppCheckMock,
  ReCaptchaEnterpriseProvider: class MockReCaptchaEnterpriseProvider {
    constructor(public siteKey: string) {}
  },
}));

vi.mock('../infrastructure/auth/firebase', () => ({
  app: fakeApp,
}));

import { ReCaptchaEnterpriseProvider } from 'firebase/app-check';

const SITE_KEY = 'test-appcheck-site-key';
const originalEnv = { ...process.env };

async function loadInitAppCheck() {
  const mod = await import('../infrastructure/auth/appCheck');
  return mod.initAppCheck;
}

function stubBrowser(hostname: string) {
  vi.stubGlobal('window', { location: { hostname } });
}

beforeEach(() => {
  vi.resetModules();
  initializeAppCheckMock.mockReset();
  delete process.env.NEXT_PUBLIC_APPCHECK_SITE_KEY;
  delete process.env.NEXT_PUBLIC_APPCHECK_ENFORCE;
  delete (globalThis as { FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean })
    .FIREBASE_APPCHECK_DEBUG_TOKEN;
});

function enableEnforcement() {
  process.env.NEXT_PUBLIC_APPCHECK_ENFORCE = 'true';
}

afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...originalEnv };
});

describe('App Check init (Phase 0.1, enforcement-gated since 2026-12-07)', () => {
  it('(a) no site key → initializeAppCheck is NOT called', async () => {
    stubBrowser('cricket-theta-snowy.vercel.app');
    const initAppCheck = await loadInitAppCheck();

    initAppCheck();

    expect(initializeAppCheckMock).not.toHaveBeenCalled();
  });

  it('(a2) blank/whitespace site key → treated as unconfigured', async () => {
    process.env.NEXT_PUBLIC_APPCHECK_SITE_KEY = '   ';
    stubBrowser('cricket-theta-snowy.vercel.app');
    const initAppCheck = await loadInitAppCheck();

    initAppCheck();

    expect(initializeAppCheckMock).not.toHaveBeenCalled();
  });

  it('(b) site key + browser → called once with ReCaptchaEnterpriseProvider and auto-refresh on', async () => {
    process.env.NEXT_PUBLIC_APPCHECK_SITE_KEY = SITE_KEY;
    enableEnforcement();
    stubBrowser('cricket-theta-snowy.vercel.app');
    const initAppCheck = await loadInitAppCheck();

    initAppCheck();

    expect(initializeAppCheckMock).toHaveBeenCalledTimes(1);
    const [appArg, options] = initializeAppCheckMock.mock.calls[0];
    expect(appArg).toBe(fakeApp);
    expect(options.provider).toBeInstanceOf(ReCaptchaEnterpriseProvider);
    expect((options.provider as unknown as { siteKey: string }).siteKey)
      .toBe(SITE_KEY);
    expect(options.isTokenAutoRefreshEnabled).toBe(true);
  });

  it('(c) second call is a no-op (idempotent)', async () => {
    process.env.NEXT_PUBLIC_APPCHECK_SITE_KEY = SITE_KEY;
    enableEnforcement();
    stubBrowser('cricket-theta-snowy.vercel.app');
    const initAppCheck = await loadInitAppCheck();

    initAppCheck();
    initAppCheck();
    initAppCheck();

    expect(initializeAppCheckMock).toHaveBeenCalledTimes(1);
  });

  it('(d) initializeAppCheck throwing → initAppCheck does not throw', async () => {
    process.env.NEXT_PUBLIC_APPCHECK_SITE_KEY = SITE_KEY;
    enableEnforcement();
    stubBrowser('cricket-theta-snowy.vercel.app');
    initializeAppCheckMock.mockImplementation(() => {
      throw new Error('app-check boom');
    });
    const initAppCheck = await loadInitAppCheck();

    expect(() => initAppCheck()).not.toThrow();
    // And the failed attempt is not retried by a later call.
    expect(() => initAppCheck()).not.toThrow();
    expect(initializeAppCheckMock).toHaveBeenCalledTimes(1);
  });

  it('(e1) localhost sets the debug token flag BEFORE initialising', async () => {
    process.env.NEXT_PUBLIC_APPCHECK_SITE_KEY = SITE_KEY;
    enableEnforcement();
    stubBrowser('localhost');
    let flagAtInitTime: unknown;
    initializeAppCheckMock.mockImplementation(() => {
      flagAtInitTime = (globalThis as { FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean })
        .FIREBASE_APPCHECK_DEBUG_TOKEN;
    });
    const initAppCheck = await loadInitAppCheck();

    initAppCheck();

    expect(initializeAppCheckMock).toHaveBeenCalledTimes(1);
    expect(flagAtInitTime).toBe(true);
    expect(
      (globalThis as { FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean })
        .FIREBASE_APPCHECK_DEBUG_TOKEN,
    ).toBe(true);
  });

  it('(e2) 127.0.0.1 also sets the debug token flag', async () => {
    process.env.NEXT_PUBLIC_APPCHECK_SITE_KEY = SITE_KEY;
    enableEnforcement();
    stubBrowser('127.0.0.1');
    const initAppCheck = await loadInitAppCheck();

    initAppCheck();

    expect(
      (globalThis as { FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean })
        .FIREBASE_APPCHECK_DEBUG_TOKEN,
    ).toBe(true);
  });

  it('(e3) a production hostname never sets the debug token flag', async () => {
    process.env.NEXT_PUBLIC_APPCHECK_SITE_KEY = SITE_KEY;
    enableEnforcement();
    stubBrowser('cricket-theta-snowy.vercel.app');
    const initAppCheck = await loadInitAppCheck();

    initAppCheck();

    expect(initializeAppCheckMock).toHaveBeenCalledTimes(1);
    expect(
      (globalThis as { FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean })
        .FIREBASE_APPCHECK_DEBUG_TOKEN,
    ).toBeUndefined();
  });

  it('(f) server environment (no window) → no-op, no throw', async () => {
    process.env.NEXT_PUBLIC_APPCHECK_SITE_KEY = SITE_KEY;
    enableEnforcement();
    const initAppCheck = await loadInitAppCheck();

    expect(() => initAppCheck()).not.toThrow();
    expect(initializeAppCheckMock).not.toHaveBeenCalled();
  });

  // ── 2026-12-07 STALL REGRESSION PINS ──────────────────────────
  // Production from v2.2.30 to v2.3.27 carried the site key with
  // enforcement OFF, and the mere provider registration hung every
  // Firestore RPC behind a never-settling reCAPTCHA token promise
  // (sync frozen, live publish/watch dead, zero errors). These two
  // tests pin the production configuration itself: site key set,
  // enforcement NOT on → the provider must never be registered.
  it('(g) REGRESSION: site key set + enforcement unset (the production state) → NOT called', async () => {
    process.env.NEXT_PUBLIC_APPCHECK_SITE_KEY = SITE_KEY;
    stubBrowser('cricket-theta-snowy.vercel.app');
    const initAppCheck = await loadInitAppCheck();

    initAppCheck();

    expect(initializeAppCheckMock).not.toHaveBeenCalled();
  });

  it('(h) REGRESSION: site key set + enforcement explicitly false → NOT called', async () => {
    process.env.NEXT_PUBLIC_APPCHECK_SITE_KEY = SITE_KEY;
    process.env.NEXT_PUBLIC_APPCHECK_ENFORCE = 'false';
    stubBrowser('cricket-theta-snowy.vercel.app');
    const initAppCheck = await loadInitAppCheck();

    initAppCheck();

    expect(initializeAppCheckMock).not.toHaveBeenCalled();
  });
});
