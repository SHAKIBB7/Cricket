/**
 * Next.js instrumentation hook (International programme Phase 0.4).
 *
 * Runs once when a server instance starts. Its only job today is to
 * boot the env-gated Sentry server monitoring on the Node.js
 * runtime; with no SENTRY_DSN configured the imported module's init
 * is a no-op and startup is unchanged. Requires
 * experimental.instrumentationHook in next.config.mjs (Next 14.2).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { initSentryServer } = await import(
      './infrastructure/monitoring/sentryServer'
    );
    await initSentryServer();
  }
}
