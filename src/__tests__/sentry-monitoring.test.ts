// @vitest-environment jsdom
/**
 * International programme Phase 0.4 — Sentry monitoring is fully
 * env-gated and inert until a DSN exists:
 *  (a) no DSN → Sentry.init is never called (client or server);
 *  (b) DSN set → init called once, error-only (tracesSampleRate 0,
 *      both replay rates 0);
 *  (c) client init is idempotent, and the client module is a no-op
 *      in a server (window-less) environment.
 * Hermetic: @sentry/nextjs is mocked and modules are re-imported
 * fresh per case so the modules' idempotency flags reset.
 *
 * Phase 5.2b: init is async — the SDK is dynamic-imported inside
 * the env check — so every case awaits the init call before
 * asserting on the mock. The behavioural contract is unchanged:
 * no DSN → the SDK module is never even imported (asserted via
 * the init mock staying silent); DSN → exactly one init.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@sentry/nextjs', () => ({ init: vi.fn() }));

const FAKE_DSN = 'https://example-key@o0.ingest.sentry.io/123';

async function sentryInitMock() {
  const Sentry = await import('@sentry/nextjs');
  return Sentry.init as unknown as ReturnType<typeof vi.fn>;
}

describe('Sentry monitoring (Phase 0.4, env-gated)', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('(a) client: no DSN → init not called', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    const { initSentryClient } = await import(
      '@/infrastructure/monitoring/sentryClient'
    );
    await initSentryClient();
    expect(await sentryInitMock()).not.toHaveBeenCalled();
  });

  it('(a) server: no DSN anywhere → init not called', async () => {
    vi.stubEnv('SENTRY_DSN', '');
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    const { initSentryServer } = await import(
      '@/infrastructure/monitoring/sentryServer'
    );
    await initSentryServer();
    expect(await sentryInitMock()).not.toHaveBeenCalled();
  });

  it('(b) client: DSN set → init once, error-only options', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', FAKE_DSN);
    const { initSentryClient } = await import(
      '@/infrastructure/monitoring/sentryClient'
    );
    await initSentryClient();
    const init = await sentryInitMock();
    expect(init).toHaveBeenCalledTimes(1);
    expect(init).toHaveBeenCalledWith(
      expect.objectContaining({
        dsn: FAKE_DSN,
        tracesSampleRate: 0,
        replaysSessionSampleRate: 0,
        replaysOnErrorSampleRate: 0,
      }),
    );
  });

  it('(b) server: SENTRY_DSN set → init once, error-only options', async () => {
    vi.stubEnv('SENTRY_DSN', FAKE_DSN);
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', '');
    const { initSentryServer } = await import(
      '@/infrastructure/monitoring/sentryServer'
    );
    await initSentryServer();
    const init = await sentryInitMock();
    expect(init).toHaveBeenCalledTimes(1);
    expect(init).toHaveBeenCalledWith(
      expect.objectContaining({
        dsn: FAKE_DSN,
        tracesSampleRate: 0,
        replaysSessionSampleRate: 0,
        replaysOnErrorSampleRate: 0,
      }),
    );
  });

  it('(b) server: falls back to NEXT_PUBLIC_SENTRY_DSN when SENTRY_DSN unset', async () => {
    vi.stubEnv('SENTRY_DSN', '');
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', FAKE_DSN);
    const { initSentryServer } = await import(
      '@/infrastructure/monitoring/sentryServer'
    );
    await initSentryServer();
    const init = await sentryInitMock();
    expect(init).toHaveBeenCalledTimes(1);
    expect(init).toHaveBeenCalledWith(
      expect.objectContaining({ dsn: FAKE_DSN }),
    );
  });

  it('(c) client: idempotent — second call does not re-init', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', FAKE_DSN);
    const { initSentryClient } = await import(
      '@/infrastructure/monitoring/sentryClient'
    );
    await initSentryClient();
    await initSentryClient();
    expect(await sentryInitMock()).toHaveBeenCalledTimes(1);
  });

  it('(c) client: no window (server environment) → no-op even with a DSN', async () => {
    vi.stubEnv('NEXT_PUBLIC_SENTRY_DSN', FAKE_DSN);
    vi.stubGlobal('window', undefined);
    const { initSentryClient } = await import(
      '@/infrastructure/monitoring/sentryClient'
    );
    await initSentryClient();
    expect(await sentryInitMock()).not.toHaveBeenCalled();
  });
});
