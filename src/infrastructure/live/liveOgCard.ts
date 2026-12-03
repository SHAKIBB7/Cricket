/**
 * liveOgCard — data for the dynamic social share card of a live
 * match (Live improvement programme Phase 1, 2026-12-01).
 *
 * When a /live/{matchId} link is shared, scrapers (Facebook,
 * WhatsApp, X) read the page's Open Graph image. The route at
 * src/app/live/[matchId]/opengraph-image.tsx renders that image
 * from the model built here: the live document fetched server-side
 * through the Firestore REST API (live_matches is public-read, so
 * the web API key from the app's own Firebase config is enough —
 * it is a public client key by design, read from the existing
 * config helper, never a new secret).
 *
 * Everything degrades to the generic app card: missing document,
 * malformed payload, unconfigured Firebase, network failure. A
 * share preview must never 500.
 */

import { getFirebaseConfig } from '../auth/firebase-config';

export interface LiveOgCardModel {
  found: boolean;
  isLive: boolean;
  teamA: string;
  teamB: string;
  /** "87-3 (4.3)" for the team's innings, or null if yet to bat. */
  scoreA: string | null;
  scoreB: string | null;
  /** Status line while live; result text once completed. */
  headline: string | null;
  tournamentName: string | null;
}

export const GENERIC_OG_CARD: LiveOgCardModel = {
  found: false,
  isLive: false,
  teamA: 'Cricket Scorer Pro',
  teamB: 'Live Match',
  scoreA: null,
  scoreB: null,
  headline: 'Watch live ball-by-ball scoring',
  tournamentName: null,
};

/** Firestore REST URL for one live_matches document. */
export function firestoreLiveDocUrl(projectId: string, apiKey: string, matchId: string): string {
  return (
    `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}` +
    `/databases/(default)/documents/live_matches/${encodeURIComponent(matchId)}` +
    `?key=${encodeURIComponent(apiKey)}`
  );
}

// ---------------------------------------------------------------------------
// Firestore REST typed-value unwrapping
// ---------------------------------------------------------------------------

type RestField = Record<string, unknown> | undefined;

function str(field: RestField): string | null {
  const v = field?.stringValue;
  return typeof v === 'string' ? v : null;
}

function num(field: RestField): number | null {
  const v = field?.integerValue ?? field?.doubleValue;
  if (typeof v === 'string') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return typeof v === 'number' ? v : null;
}

function mapFields(field: RestField): Record<string, RestField> | null {
  const mv = field?.mapValue as { fields?: Record<string, RestField> } | undefined;
  return mv && typeof mv === 'object' && mv.fields ? mv.fields : null;
}

function arrayValues(field: RestField): RestField[] {
  const av = field?.arrayValue as { values?: RestField[] } | undefined;
  return av && Array.isArray(av.values) ? av.values : [];
}

function formatInningsScore(inn: Record<string, RestField>): string | null {
  const runs = num(inn.runs);
  const wickets = num(inn.wickets);
  const oversText = str(inn.oversText);
  if (runs == null || wickets == null) return null;
  return oversText ? `${runs}-${wickets} (${oversText})` : `${runs}-${wickets}`;
}

function teamScore(
  fields: Record<string, RestField>,
  team: string,
  used: Set<number>,
): string | null {
  const innings = arrayValues(fields.innings);
  for (let idx = 0; idx < innings.length; idx += 1) {
    if (used.has(idx)) continue;
    const inn = mapFields(innings[idx]);
    if (!inn || str(inn.team) !== team) continue;
    // Bug Hunt 5 (C5-7): claim the innings only once it is known
    // to yield a real score. Claiming before the format check let
    // a malformed innings (no runs/wickets) consume the slot, so
    // the first row rendered blank and the second same-named row
    // took the one valid innings — attribution shifted by the
    // malformed entry. A malformed innings claims nothing and the
    // scan falls through to the next usable one.
    const score = formatInningsScore(inn);
    if (score == null) continue;
    used.add(idx);
    return score;
  }
  return null;
}

/**
 * Parse a Firestore REST document response into the card model.
 * Returns null when the payload is not a usable live document
 * (missing fields envelope, no team names) — the caller falls
 * back to the generic card.
 */
export function parseFirestoreLiveDoc(json: unknown): LiveOgCardModel | null {
  if (!json || typeof json !== 'object') return null;
  const fields = (json as { fields?: Record<string, RestField> }).fields;
  if (!fields || typeof fields !== 'object') return null;
  const teamA = str(fields.teamA);
  const teamB = str(fields.teamB);
  if (!teamA || !teamB) return null;
  const status = str(fields.status);
  const isLive = status === 'live';
  const resultText = str(fields.resultText);
  const statusLine = str(fields.statusLine);
  // Bug Hunt 4 (C-LOW-4): two user teams can share one display
  // name. A name-only lookup would return the FIRST innings for
  // both card rows when teamA === teamB; claiming innings as they
  // are matched makes the second row fall through to the next
  // innings with that name (positional fallback), so the share
  // card shows both real scores. With distinct names nothing
  // changes — the other row's innings never matches this name.
  const usedInnings = new Set<number>();
  return {
    found: true,
    isLive,
    teamA,
    teamB,
    scoreA: teamScore(fields, teamA, usedInnings),
    scoreB: teamScore(fields, teamB, usedInnings),
    headline: isLive ? statusLine : (resultText ?? statusLine),
    tournamentName: str(fields.tournamentName),
  };
}

type Fetcher = (url: string, init?: Record<string, unknown>) => Promise<{
  ok: boolean;
  json: () => Promise<unknown>;
}>;

/**
 * Fetch the card model for a match. `fetcher` is injectable for
 * tests; in the app it is the global fetch, called with a 30s
 * revalidate so shared previews stay near-live without hammering
 * Firestore on every scraper hit.
 */
export async function fetchLiveOgCard(
  matchId: string,
  fetcher?: Fetcher,
): Promise<LiveOgCardModel> {
  try {
    const { apiKey, projectId } = getFirebaseConfig();
    const doFetch: Fetcher =
      fetcher ?? ((url, init) => fetch(url, init as RequestInit) as Promise<any>);
    const res = await doFetch(firestoreLiveDocUrl(projectId, apiKey, matchId), {
      next: { revalidate: 30 },
    });
    if (!res.ok) return GENERIC_OG_CARD;
    const parsed = parseFirestoreLiveDoc(await res.json());
    return parsed ?? GENERIC_OG_CARD;
  } catch {
    return GENERIC_OG_CARD;
  }
}
