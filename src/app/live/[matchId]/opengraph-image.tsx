/**
 * Dynamic Open Graph image for /live/{matchId} (Live improvement
 * programme Phase 1, 2026-12-01): a shared link previews the
 * CURRENT score — team names, both innings scores, a LIVE badge —
 * instead of a generic app card.
 *
 * The data comes from the public live_matches document through
 * the Firestore REST API (see liveOgCard.ts); every failure path
 * renders the generic card, never an error.
 *
 * Bengali team names render as real glyphs via the bundled Noto
 * Sans Bengali fonts (see ogFonts.ts; International programme
 * Phase 0.3, 2026-12-04) — Satori's built-in font is Latin-only.
 *
 * Shell build: the Capacitor static export generates this route
 * only for the `_` placeholder param (the same generateStaticParams
 * pattern as page.tsx), which short-circuits to the generic card —
 * no network at export time. In production, real match ids are
 * generated on demand and revalidated every 30s.
 */

import { ImageResponse } from 'next/og';
import { fetchLiveOgCard, GENERIC_OG_CARD, type LiveOgCardModel } from '@/infrastructure/live/liveOgCard';
import { loadOgFonts, OG_FONT_FAMILY } from './ogFonts';

export const alt = 'Cricket Scorer Pro — Live Match';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';
export const revalidate = 30;

export function generateStaticParams() {
  return [{ matchId: '_' }];
}

function TeamRow({ name, score }: { name: string; score: string | null }) {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', width: '100%' }}>
      <div
        style={{
          display: 'flex',
          fontSize: 54,
          fontWeight: 800,
          color: '#FFFFFF',
          letterSpacing: '-0.5px',
          maxWidth: 760,
          overflow: 'hidden',
        }}
      >
        {name}
      </div>
      <div
        style={{
          display: 'flex',
          fontSize: 54,
          fontWeight: 800,
          color: score ? '#34D399' : '#9DB8A9',
        }}
      >
        {score ?? 'Yet to bat'}
      </div>
    </div>
  );
}

/** The not-found / unconfigured fallback: an app card, with no
 * fake teams or "Yet to bat" rows. */
function GenericCard() {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        width: '100%',
        height: '100%',
        padding: '56px 64px',
        background: 'linear-gradient(135deg, #0B3D2E 0%, #065F46 100%)',
        fontFamily: OG_FONT_FAMILY,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          background: '#DC2626',
          color: '#FFFFFF',
          fontSize: 26,
          fontWeight: 800,
          letterSpacing: '2px',
          padding: '10px 22px',
          borderRadius: 999,
        }}
      >
        <div style={{ display: 'flex', width: 14, height: 14, borderRadius: 999, background: '#FFFFFF', marginRight: 12 }} />
        LIVE CRICKET
      </div>
      <div style={{ display: 'flex', fontSize: 84, fontWeight: 800, color: '#FFFFFF', marginTop: 40, letterSpacing: '-1px' }}>
        Cricket Scorer Pro
      </div>
      <div style={{ display: 'flex', fontSize: 36, fontWeight: 700, color: '#34D399', marginTop: 18 }}>
        Watch live ball-by-ball scoring
      </div>
    </div>
  );
}

function Card({ card }: { card: LiveOgCardModel }) {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        height: '100%',
        padding: '56px 64px',
        background: 'linear-gradient(135deg, #0B3D2E 0%, #065F46 100%)',
        fontFamily: OG_FONT_FAMILY,
      }}
    >
      {/* Top strip: badge + app name */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
        {card.isLive ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              background: '#DC2626',
              color: '#FFFFFF',
              fontSize: 26,
              fontWeight: 800,
              letterSpacing: '2px',
              padding: '10px 22px',
              borderRadius: 999,
            }}
          >
            <div style={{ display: 'flex', width: 14, height: 14, borderRadius: 999, background: '#FFFFFF', marginRight: 12 }} />
            LIVE
          </div>
        ) : (
          <div
            style={{
              display: 'flex',
              background: 'rgba(255,255,255,0.14)',
              color: '#C4DCCD',
              fontSize: 26,
              fontWeight: 800,
              letterSpacing: '2px',
              padding: '10px 22px',
              borderRadius: 999,
            }}
          >
            {card.found ? 'RESULT' : 'LIVE CRICKET'}
          </div>
        )}
        <div style={{ display: 'flex', fontSize: 26, fontWeight: 800, letterSpacing: '2px', color: '#9DB8A9' }}>
          CRICKET SCORER PRO
        </div>
      </div>

      {/* Teams + scores */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 26, marginTop: 74, width: '100%' }}>
        <TeamRow name={card.teamA} score={card.scoreA} />
        <TeamRow name={card.teamB} score={card.scoreB} />
      </div>

      {/* Headline */}
      <div style={{ display: 'flex', flexDirection: 'column', marginTop: 'auto', width: '100%' }}>
        {card.tournamentName ? (
          <div style={{ display: 'flex', fontSize: 24, fontWeight: 700, letterSpacing: '1.5px', color: '#9DB8A9', marginBottom: 10 }}>
            {card.tournamentName.toUpperCase()}
          </div>
        ) : null}
        <div style={{ display: 'flex', fontSize: 34, fontWeight: 700, color: '#E7F2EA' }}>
          {card.headline ?? 'Watch live ball-by-ball scoring'}
        </div>
      </div>
    </div>
  );
}

export default async function Image({ params }: { params: Promise<{ matchId: string }> }) {
  // Next 15: route params arrive as a Promise (async request APIs).
  const { matchId } = await params;
  const card =
    matchId === '_' ? GENERIC_OG_CARD : await fetchLiveOgCard(matchId);
  // Bengali-capable fonts (Phase 0.3): without them Satori draws
  // Bengali team names as boxes. loadOgFonts never throws — on any
  // failure it yields [], and the card renders as it did before.
  const fonts = await loadOgFonts();
  return new ImageResponse(card.found ? <Card card={card} /> : <GenericCard />, {
    ...size,
    // Only pass the option when fonts actually loaded: an explicitly
    // empty array disables Satori's built-in fallback font and throws
    // "No fonts are loaded" (v2.2.30 build-gate catch).
    ...(fonts.length > 0 ? { fonts } : {}),
  });
}
