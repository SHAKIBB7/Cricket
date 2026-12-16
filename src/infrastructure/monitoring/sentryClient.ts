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
 * Phase 5.2b (performance trims): the SDK itself is now loaded with
 * a dynamic import() INSIDE the env check. Previously this module
 * statically imported @sentry/nextjs, which put the ~52 KB gz SDK
 * chunk in every route's initial bundle even though it could never
 * initialise without a DSN. With no DSN configured the import never
 * fires and the SDK chunk is fetched by nobody; with a DSN it loads
 * a beat later from ErrorReporterMount's effect, exactly as before.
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

let initStarted = false;

/**
 * Initialise Sentry in the browser. Idempotent and browser-only:
 * calling it on the server, twice, or without a DSN is a no-op.
 * Async since Phase 5.2b (the SDK is dynamic-imported); callers
 * fire-and-forget from an effect.
 */
export async function initSentryClient(): Promise<void> {
  if (initStarted) return;
  if (typeof window === 'undefined') return;
  const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
  if (!dsn) return;
  // Set the guard BEFORE the await: an async function's body runs
  // synchronously up to its first await, so two back-to-back calls
  // still initialise exactly once.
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
    // Monitoring must never break the app: a failed chunk load
    // (offline first visit) simply leaves Sentry off for the
    // session, like the unconfigured case.
  }
}

/**
 * Production Readiness 2026-12-16 (D): capture an error the app
 * already handled (error boundaries) into Sentry when a DSN is
 * configured. Inert without a DSN — the dynamic import never
 * fires — and never throws into the caller.
 */
export function captureClientError(error: unknown, source: string): void {
  if (typeof window === 'undefined') return;
  if (!process.env.NEXT_PUBLIC_SENTRY_DSN) return;
  void (async () => {
    try {
      await initSentryClient();
      const Sentry = await import('@sentry/nextjs');
      Sentry.captureException(error, { tags: { source } });
    } catch {
      // Monitoring must never break the app.
    }
  })();
}
