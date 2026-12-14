/**
 * Pure helpers for the Tournament Discovery page (2026-12-14):
 * every public tournament in one place, so a spectator anywhere
 * can find and follow another scorer's tournament without a
 * shared link. Kept React- and Firestore-free so the list
 * mapping, search and card-state picks are unit-testable.
 */

import { pickLatestResult, pickNextFixture } from './followedTournamentCard';
import type { LiveTournamentDocument, LiveTournamentFixture } from './types';

/** Spark safety: the discovery query never reads more than this
 * many snapshot documents, however many tournaments go public. */
export const DISCOVERY_LIMIT = 50;

/**
 * Defensive mapping of raw snapshot documents into the discovery
 * list: drops malformed docs (missing id/name — a forged or
 * half-written document must not break the page), clamps a
 * future updatedAtMs to the viewer's clock (the D-M1 lesson: a
 * forged timestamp must not pin a doc atop the list forever),
 * dedupes by tournamentId, sorts most-recently-updated first
 * and caps at DISCOVERY_LIMIT.
 */
/**
 * Defensive normalization of ONE raw snapshot document
 * (2026-12-14 audit): rules validate only top-level shape, so
 * a forged/half-written doc can carry missing standings /
 * leaders / fixtures or a non-numeric matchOvers — the Centre
 * and Home card dereference those and blanked. Every consumer
 * gets arrays and numbers it can trust; identity fields are
 * the caller's to validate.
 */
export function normalizeLiveTournament(
  doc: LiveTournamentDocument,
  nowMs: number,
): LiveTournamentDocument {
  const leaders = (doc.leaders ?? {}) as Partial<LiveTournamentDocument['leaders']>;
  return {
    ...doc,
    format: typeof doc.format === 'string' ? doc.format : '',
    matchOvers:
      typeof doc.matchOvers === 'number' && Number.isFinite(doc.matchOvers)
        ? doc.matchOvers
        : 0,
    teams: Array.isArray(doc.teams) ? doc.teams.filter((t) => typeof t === 'string') : [],
    fixtures: Array.isArray(doc.fixtures) ? doc.fixtures : [],
    standings: Array.isArray(doc.standings) ? doc.standings : [],
    leaders: {
      batting: Array.isArray(leaders.batting) ? leaders.batting : [],
      bowling: Array.isArray(leaders.bowling) ? leaders.bowling : [],
      mvp: Array.isArray(leaders.mvp) ? leaders.mvp : [],
    },
    squads: Array.isArray(doc.squads) ? doc.squads : undefined,
    updatedAtMs: Math.min(doc.updatedAtMs ?? 0, nowMs),
  };
}

export function normalizeDiscoveryList(
  docs: LiveTournamentDocument[],
  nowMs: number,
  limit: number = DISCOVERY_LIMIT,
): LiveTournamentDocument[] {
  const seen = new Set<string>();
  const out: LiveTournamentDocument[] = [];
  for (const doc of docs) {
    if (!doc || typeof doc.tournamentId !== 'string' || doc.tournamentId.length === 0) continue;
    if (typeof doc.name !== 'string' || doc.name.length === 0) continue;
    if (seen.has(doc.tournamentId)) continue;
    seen.add(doc.tournamentId);
    out.push(normalizeLiveTournament(doc, nowMs));
  }
  out.sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0));
  return out.slice(0, Math.max(0, limit));
}

function foldForSearch(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Client-side search over the fetched list: matches the
 * tournament name or any team name, case-insensitively. An
 * empty/whitespace query returns the list unchanged.
 */
export function filterTournamentsByQuery(
  list: LiveTournamentDocument[],
  query: string,
): LiveTournamentDocument[] {
  const q = foldForSearch(query);
  if (!q) return list;
  return list.filter(
    (doc) =>
      foldForSearch(doc.name).includes(q) ||
      doc.teams.some((team) => typeof team === 'string' && foldForSearch(team).includes(q)),
  );
}

export type DiscoveryCardState =
  | { kind: 'champion'; champion: string }
  | { kind: 'next'; fixture: LiveTournamentFixture }
  | { kind: 'latest'; fixture: LiveTournamentFixture }
  | { kind: 'none' };

/**
 * The one state line a discovery card shows: champion beats
 * next fixture beats latest result (the same precedence as the
 * Home followed card).
 */
export function discoveryCardState(
  snapshot: LiveTournamentDocument,
  nowMs: number,
): DiscoveryCardState {
  if (snapshot.champion) return { kind: 'champion', champion: snapshot.champion };
  const next = pickNextFixture(snapshot, nowMs);
  if (next) return { kind: 'next', fixture: next };
  const latest = pickLatestResult(snapshot);
  if (latest?.resultText) return { kind: 'latest', fixture: latest };
  return { kind: 'none' };
}

export interface RecencyBucket {
  unit: 'now' | 'minutes' | 'hours' | 'days';
  value: number;
}

/** "Updated … ago" bucket for a snapshot's publish time. */
export function recencyBucket(updatedAtMs: number, nowMs: number): RecencyBucket {
  const ageMs = Math.max(0, nowMs - (updatedAtMs ?? 0));
  const minutes = Math.floor(ageMs / 60_000);
  if (minutes < 1) return { unit: 'now', value: 0 };
  if (minutes < 60) return { unit: 'minutes', value: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { unit: 'hours', value: hours };
  return { unit: 'days', value: Math.floor(hours / 24) };
}
