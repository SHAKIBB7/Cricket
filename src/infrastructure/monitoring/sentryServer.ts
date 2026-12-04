/**
 * Sentry error monitoring — SERVER (International programme Phase 0.4).
 *
 * Loaded only by src/instrumentation.ts's register() hook on the
 * Node.js runtime. Fully env-gated and inert until configured: unless
 * SENTRY_DSN (server-only variable; falls back to the public
 * NEXT_PUBLIC_SENTRY_DSN when the server one is unset) is non-empty,
 * this does nothing at all and the server behaves exactly as before.
 *
 * Same error-only posture as the client: no tracing, no replay.
 * Once initialised, unhandled errors in API routes and other server
 * code are captured by the SDK's default integrations — routes are
 * deliberately NOT wrapped individually.
 */
import * as Sentry from '@sentry/nextjs';

let initialised = false;

/**
 * Initialise Sentry on the server. Idempotent; a no-op when no DSN
 * is configured.
 */
export function initSentryServer(): void {
  if (initialised) return;
  const dsn = process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN;
  if (!dsn) return;
  Sentry.init({
    dsn,
    // Error-only: no tracing, no replay (see header).
    tracesSampleRate: 0,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    environment: process.env.NODE_ENV,
  });
  initialised = true;
}
