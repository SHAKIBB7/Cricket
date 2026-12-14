import React from 'react';
import TournamentDiscoveryPage from './client';

/**
 * Tournament Discovery (2026-12-14): static route listing every
 * public tournament. It sits beside the dynamic /live/[matchId]
 * segment — Next resolves the static segment first, and
 * vercel.json carries an explicit /live/tournaments rewrite
 * before the general /live/:matchId shell rewrite so a cold
 * deep link can never be mistaken for a match id.
 */
export default function Page() {
  return <TournamentDiscoveryPage />;
}
