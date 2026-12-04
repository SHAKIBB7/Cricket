'use client';

import { useEffect } from 'react';
import { installErrorHandlers } from '@/lib/errorReporter';
import { initSentryClient } from '@/infrastructure/monitoring/sentryClient';

/**
 * Mounts the in-house error monitoring handlers exactly once.
 * Renders nothing. The coordinator wires this into the root
 * layout next to <AppToastHost />.
 */
export function ErrorReporterMount() {
  useEffect(() => {
    installErrorHandlers();
    // Sentry (Phase 0.4): env-gated — a no-op until
    // NEXT_PUBLIC_SENTRY_DSN is configured. Phase 5.2b: the init
    // dynamic-imports the SDK behind that check, so this stays
    // fire-and-forget.
    void initSentryClient();
  }, []);
  return null;
}
