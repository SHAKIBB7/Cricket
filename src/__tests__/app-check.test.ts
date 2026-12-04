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
  delete (globalThis as { FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean })
    .FIREBASE_APPCHECK_DEBUG_TOKEN;
});

afterEach(() => {
  vi.unstubAllGlobals();
  process.env = { ...originalEnv };
});

describe('App Check init (Phase 0.1, monitor mode)', () => {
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
    stubBrowser('cricket-theta-snowy.vercel.app');
    const initAppCheck = await loadInitAppCheck();

    initAppCheck();
    initAppCheck();
    initAppCheck();

    expect(initializeAppCheckMock).toHaveBeenCalledTimes(1);
  });

  it('(d) initializeAppCheck throwing → initAppCheck does not throw', async () => {
    process.env.NEXT_PUBLIC_APPCHECK_SITE_KEY = SITE_KEY;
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
    const initAppCheck = await loadInitAppCheck();

    expect(() => initAppCheck()).not.toThrow();
    expect(initializeAppCheckMock).not.toHaveBeenCalled();
  });
});
