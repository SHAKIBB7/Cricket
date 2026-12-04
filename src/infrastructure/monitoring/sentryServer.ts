/**
 * Sentry error monitoring — SERVER (International programme Phase 0.4).
 *
 * Loaded only by src/instrumentation.ts's register() hook on the
 * Node.js runtime. Fully env-gated and inert until configured: unless
 * SENTRY_DSN (server-only variable; falls back to the public
 * NEXT_PUBLIC_SENTRY_DSN when the server one is unset) is non-empty,
 * this does nothing at all and the server behaves exactly as before.
 *
 * Phase 5.2b (performance trims): the SDK is dynamic-imported inside
 * the env check, mirroring sentryClient — the module (already lazy
 * via instrumentation.ts) no longer statically binds @sentry/nextjs,
 * so the SDK only loads when a DSN is actually configured.
 *
 * Same error-only posture as the client: no tracing, no replay.
 * Once initialised, unhandled errors in API routes and other server
 * code are captured by the SDK's default integrations — routes are
 * deliberately NOT wrapped individually.
 */

let initStarted = false;

/**
 * Initialise Sentry on the server. Idempotent; a no-op when no DSN
 * is configured.
 */
export async function initSentryServer(): Promise<void> {
  if (initStarted) return;
  const dsn = process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN;
  if (!dsn) return;
  // Guard set before the await so concurrent register() calls
  // cannot double-initialise (see sentryClient).
  initStarted = true;
  try {
    const Sentry = await import('@sentry/nextjs');
    Sentry.init({
      dsn,
      // Error-only: no tracing, no replay (see header).
      tracesSampleRate: 0,
      replaysSessionSampleRate: 0,
      replaysOnErrorSampleRate: 0,
      environment: process.env.NODE_ENV,
    });
  } catch {
    // Monitoring must never break server startup.
  }
}
