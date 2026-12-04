import React from 'react';
import UmpireMatchPage from './client';

/**
 * Server wrapper (Capacitor static export): emits the `_` placeholder
 * shell; the real match id is recovered after mount by
 * useShellRouteParam. Web behaviour unchanged. See the parent live
 * route's wrapper for the full rationale.
 */
export function generateStaticParams() {
  return [{ matchId: '_' }];
}

export default function Page() {
  return <UmpireMatchPage />;
}
