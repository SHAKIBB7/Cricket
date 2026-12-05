/**
 * MVP / Player-of-the-Tournament table.
 *
 * Counts Man-of-the-Match awards per player across one
 * tournament's match set — the SAME set the cap leaderboards use
 * (NetRunRateEngine.selectTournamentMatches: tournament-linked,
 * no super-over records, no abandoned / no-result matches).
 *
 * Identity is playerId-first, exactly like the leaderboards'
 * bug-hunt C-7 keying: an award whose momStats carries the stable
 * F9 playerId aggregates under that id, so two different players
 * who share a name stay separate rows. Legacy matches that only
 * recorded the winner's name (match.mom, no momStats) aggregate
 * under the cleaned name and contribute no runs/wickets.
 *
 * No new points system is invented: the ranking is the awards
 * count. The only tiebreak number is the sum of the MoM engine's
 * OWN per-match impact score (momStats.finalScore, falling back
 * to momStats.points) — the same scale the engine already used to
 * pick each match's winner — then name, for determinism.
 */

import { MatchScorecard } from '../cricket/types';
import { NetRunRateEngine } from './NetRunRateEngine';
import { MvpEntry } from './types';
import { cleanPlayerName } from '../cricket/formatters';

interface MvpAccumulator {
 playerId: string | null;
 name: string;
 nameAt: string;
 awards: number;
 matchIds: string[];
 totalRuns: number;
 totalWickets: number;
 totalImpact: number;
 /** team -> appearances / most recent award timestamp, for majority + recency resolution. */
 teams: Map<string, { count: number; latestAt: string }>;
}

export class MvpEngine {
 static generateMvpTable(
 tournamentId: string,
 matches: MatchScorecard[]
 ): MvpEntry[] {
 const table = new Map<string, MvpAccumulator>();

 // Bug Hunt 6 (suspect C S4, hardened): the caller's array is
 // not trusted to be a set — the same match passed twice used
 // to count its award twice, and an ONGOING match with stored
 // momStats (the score page resolves MoM onto in-progress
 // scorecards too) counted an award that has not been won yet.
 // Mirror standings' processedMatchIds defence and count only
 // COMPLETED matches.
 const processedMatchIds = new Set<string>();

 for (const match of NetRunRateEngine.selectTournamentMatches(tournamentId, matches)) {
 if (processedMatchIds.has(match.id)) continue;
 processedMatchIds.add(match.id);
 if (match.status !== 'COMPLETED') continue;
 const stats = match.momStats;
 const name = cleanPlayerName(stats?.name) || cleanPlayerName(match.mom);
 if (!name) {
 // No award recorded for this match (unfinished, or the
 // MoM engine found no winner) — nothing to count.
 continue;
 }

 const playerId = stats?.playerId ? stats.playerId : null;
 // Same keying as the cap leaderboards (bug hunt C-7).
 const key = playerId ? `pid:${playerId}` : `name:${name.toLowerCase()}`;
 const at = match.createdAt || match.updatedAt || '';

 let entry = table.get(key);
 if (!entry) {
 entry = {
 playerId,
 name,
 nameAt: at,
 awards: 0,
 matchIds: [],
 totalRuns: 0,
 totalWickets: 0,
 totalImpact: 0,
 teams: new Map(),
 };
 table.set(key, entry);
 }

 entry.awards += 1;
 entry.matchIds.push(match.id);
 entry.totalRuns += stats?.runs ?? 0;
 entry.totalWickets += stats?.wickets ?? 0;
 entry.totalImpact += stats?.finalScore ?? stats?.points ?? 0;

 // A renamed player's newest display name wins.
 if (at >= entry.nameAt) {
 entry.name = name;
 entry.nameAt = at;
 }

 const team = MvpEngine.resolveAwardTeam(match, playerId, name.toLowerCase());
 if (team) {
 const seen = entry.teams.get(team);
 if (seen) {
 seen.count += 1;
 if (at > seen.latestAt) seen.latestAt = at;
 } else {
 entry.teams.set(team, { count: 1, latestAt: at });
 }
 }
 }

 return Array.from(table.values())
 .map((entry) => ({
 playerId: entry.playerId,
 name: entry.name,
 team: MvpEngine.majorityTeam(entry.teams),
 awards: entry.awards,
 matchIds: entry.matchIds,
 totalRuns: entry.totalRuns,
 totalWickets: entry.totalWickets,
 totalImpact: entry.totalImpact,
 }))
 .sort((a, b) => {
 if (b.awards !== a.awards) return b.awards - a.awards;
 if (b.totalImpact !== a.totalImpact) return b.totalImpact - a.totalImpact;
 const byName = a.name.localeCompare(b.name);
 if (byName !== 0) return byName;
 return (a.playerId ?? '').localeCompare(b.playerId ?? '');
 });
 }

 /**
 * The team an award belongs to: momStats.team when the MoM
 * engine recorded it, otherwise derived from the match itself —
 * squads first (stable id, then name), then the innings cards
 * (batters belong to the batting team, bowlers to the bowling
 * team). Returns undefined when the match cannot say.
 */
 private static resolveAwardTeam(
 match: MatchScorecard,
 playerId: string | null,
 nameKey: string
 ): string | undefined {
 const recorded = match.momStats?.team?.trim();
 if (recorded) return recorded;

 const squads: Array<{ team: string; players?: { id: string; name: string }[] }> = [
 { team: match.teamA, players: match.teamASquad },
 { team: match.teamB, players: match.teamBSquad },
 ];
 if (playerId) {
 for (const squad of squads) {
 if (squad.players?.some((p) => p.id === playerId)) return squad.team;
 }
 }
 for (const squad of squads) {
 if (squad.players?.some((p) => cleanPlayerName(p.name).toLowerCase() === nameKey)) {
 return squad.team;
 }
 }

 for (const inn of [match.firstInnings, match.secondInnings]) {
 if (!inn) continue;
 const batted = (inn.players || []).some(
 (p) =>
 (playerId !== null && p.playerId === playerId) ||
 cleanPlayerName(p.name).toLowerCase() === nameKey
 );
 if (batted) return inn.team;
 const bowled = (inn.bowlers || []).some(
 (b) =>
 (playerId !== null && b.playerId === playerId) ||
 cleanPlayerName(b.name).toLowerCase() === nameKey
 );
 if (bowled) return inn.bowlingTeam;
 }

 return undefined;
 }

 /** Most award appearances wins; a tie goes to the most recent team, then alphabetical. */
 private static majorityTeam(
 teams: Map<string, { count: number; latestAt: string }>
 ): string {
 let best = '';
 let bestCount = -1;
 let bestAt = '';
 for (const [team, seen] of teams) {
 if (
 seen.count > bestCount ||
 (seen.count === bestCount && seen.latestAt > bestAt) ||
 (seen.count === bestCount && seen.latestAt === bestAt && team < best)
 ) {
 best = team;
 bestCount = seen.count;
 bestAt = seen.latestAt;
 }
 }
 return best;
 }
}
