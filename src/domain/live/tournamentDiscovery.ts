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
const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max = 300): string =>
  typeof v === 'string' ? v.slice(0, max) : '';
const num = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : 0;
const optStr = (v: unknown, max = 300): string | undefined =>
  typeof v === 'string' && v ? v.slice(0, max) : undefined;

/**
 * Bug Hunt 8 T1: deep-normalize nested elements. Rules validate
 * only the top level, so a forged doc could carry fixtures:
 * [null], standings with string netRunRate, squads without
 * players — each crashed Discovery/Centre/Home consumers that
 * dereference them. Every nested element is rebuilt with
 * trusted types; non-object elements are dropped.
 */
export function normalizeLiveTournament(
  doc: LiveTournamentDocument,
  nowMs: number,
): LiveTournamentDocument {
  const leaders = (doc.leaders ?? {}) as Partial<LiveTournamentDocument['leaders']>;
  const normLeader = (l: unknown) =>
    isRecord(l)
      ? { name: str(l.name, 80), team: str(l.team, 80), value: num(l.value), detail: str(l.detail, 200) }
      : null;
  const normLeaders = (arr: unknown) =>
    (Array.isArray(arr) ? arr.slice(0, 10) : [])
      .map(normLeader)
      .filter((l): l is NonNullable<typeof l> => l !== null && l.name.length > 0);
  const normPlayer = (p: unknown) => {
    if (!isRecord(p) || !str(p.name)) return null;
    const bat = isRecord(p.batting)
      ? {
          innings: num(p.batting.innings), runs: num(p.batting.runs),
          highScore: num(p.batting.highScore), average: num(p.batting.average),
          strikeRate: num(p.batting.strikeRate), fifties: num(p.batting.fifties),
          hundreds: num(p.batting.hundreds), fours: num(p.batting.fours),
          sixes: num(p.batting.sixes),
        }
      : undefined;
    const bowl = isRecord(p.bowling)
      ? {
          innings: num(p.bowling.innings), wickets: num(p.bowling.wickets),
          bestFigures: str(p.bowling.bestFigures, 40), economy: num(p.bowling.economy),
          average: num(p.bowling.average),
        }
      : undefined;
    return {
      name: str(p.name, 80),
      playerId: optStr(p.playerId, 120),
      captain: p.captain === true ? true : undefined,
      matches: num(p.matches),
      batting: bat,
      bowling: bowl,
      momAwards: typeof p.momAwards === 'number' && Number.isFinite(p.momAwards) ? p.momAwards : undefined,
    };
  };
  return {
    ...doc,
    name: str(doc.name, 120),
    ownerUid: str(doc.ownerUid, 120),
    champion: optStr(doc.champion, 80),
    format: typeof doc.format === 'string' ? doc.format.slice(0, 40) : '',
    matchOvers:
      typeof doc.matchOvers === 'number' && Number.isFinite(doc.matchOvers)
        ? Math.min(100, Math.max(0, doc.matchOvers))
        : 0,
    teams: Array.isArray(doc.teams)
      ? doc.teams
          .filter((t) => typeof t === 'string')
          .slice(0, 32)
          .map((t) => t.slice(0, 80))
      : [],
    fixtures: (Array.isArray(doc.fixtures) ? doc.fixtures.slice(0, 200) : [])
      .filter(isRecord)
      .map((f) => ({
        id: str(f.id, 120),
        round: num(f.round),
        stage: str(f.stage, 40),
        homeTeam: str(f.homeTeam, 80),
        awayTeam: optStr(f.awayTeam, 80),
        scheduledAt: optStr(f.scheduledAt, 40),
        venue: optStr(f.venue, 120),
        status: f.status === 'completed' ? ('completed' as const) : ('scheduled' as const),
        winner: optStr(f.winner, 80),
        resultText: optStr(f.resultText, 200),
        matchId: optStr(f.matchId, 120),
      })),
    standings: (Array.isArray(doc.standings) ? doc.standings.slice(0, 32) : [])
      .filter(isRecord)
      .map((s) => ({
        team: str(s.team, 80),
        played: num(s.played),
        wins: num(s.wins),
        losses: num(s.losses),
        ties: num(s.ties),
        points: num(s.points),
        netRunRate: num(s.netRunRate),
      })),
    leaders: {
      batting: normLeaders(leaders.batting),
      bowling: normLeaders(leaders.bowling),
      mvp: normLeaders(leaders.mvp),
    },
    squads: Array.isArray(doc.squads)
      ? doc.squads.filter(isRecord).slice(0, 32).map((sq) => ({
          team: str(sq.team, 80),
          captain: optStr(sq.captain, 80),
          manager: optStr(sq.manager, 80),
          players: (Array.isArray(sq.players) ? sq.players.slice(0, 30) : [])
            .map(normPlayer)
            .filter((p): p is NonNullable<typeof p> => p !== null),
        }))
      : undefined,
    updatedAtMs: Math.min(
      typeof doc.updatedAtMs === 'number' && Number.isFinite(doc.updatedAtMs)
        ? doc.updatedAtMs
        : 0,
      nowMs,
    ),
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
