import React from 'react';
import LiveTournamentHubPage from './client';

/**
 * Server wrapper (Capacitor static export): emits the `_` placeholder
 * shell; the real tournament key is recovered after mount by
 * useShellRouteParam. Web behaviour unchanged. See the live match
 * route's wrapper for the full rationale.
 */
export function generateStaticParams() {
  return [{ key: '_' }];
}

export default function Page() {
  return <LiveTournamentHubPage />;
}
