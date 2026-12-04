/**
 * Sentry error monitoring — CLIENT (International programme Phase 0.4).
 *
 * Fully env-gated and inert until configured: unless
 * NEXT_PUBLIC_SENTRY_DSN is non-empty at build time this module does
 * nothing at all — no init, no network, no behaviour change — so the
 * app behaves exactly as it did before Sentry was integrated. The
 * owner creates the Sentry project and sets the DSN later; no code
 * change is needed to switch monitoring on.
 *
 * Error-only capture by design: no performance tracing
 * (tracesSampleRate 0) and no session replay (both replay rates 0) —
 * privacy for users and headroom on the free-tier quota.
 *
 * Mounted once from ErrorReporterMount (root layout), next to the
 * in-house error reporter; the two are complementary — the in-house
 * buffer stays on-device for support sessions, Sentry is the
 * aggregate production view.
 */
import * as Sentry from '@sentry/nextjs';

let initialised = false;

/**
 * Initialise Sentry in the browser. Idempotent and browser-only:
 * calling it on the server, twice, or without a DSN is a no-op.
 */
export function initSentryClient(): void {
  if (initialised) return;
  if (typeof window === 'undefined') return;
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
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
