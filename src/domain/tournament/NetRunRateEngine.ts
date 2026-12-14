/**
 * NetRunRateEngine & Tournament Leaderboards
 * Strictly implements the official ICC Net Run Rate rule:
 *"If a team is all out before their allotted overs, their run rate is calculated
 * by dividing by their full quota of overs."
 */

import { MatchScorecard } from '../cricket/types';
import { DotBallAnalytics } from '../cricket/analytics/DotBallAnalytics';
import { isRetiredHurtFallOfWicket } from '../cricket/dismissals';
import { BattingLeader, BowlingLeader } from './types';
import { cleanPlayerName, playerNameKey, strikeRate, economyRate } from '../cricket/formatters';

export class NetRunRateEngine {
 /**
 * Calculates actual divider balls for an innings according to ICC rules
 */
 static getNrrBallsForInnings(
 wickets: number,
 actualBalls: number,
 matchTotalOvers: number,
 maxPlayers: number = 11
): number {
 const maxWickets = Math.max(1, maxPlayers - 1);
 if (matchTotalOvers > 0 && wickets >= maxWickets) {
 return matchTotalOvers * 6; // All-out rule: divide by full quota of allotted overs
 }
 return actualBalls;
 }

 static calculateNrr(
 runsFor: number,
 ballsFor: number,
 runsAgainst: number,
 ballsAgainst: number
): number {
 const oversFor = ballsFor > 0 ? ballsFor / 6.0 : 0;
 const oversAgainst = ballsAgainst > 0 ? ballsAgainst / 6.0 : 0;

 const forRate = oversFor > 0 ? runsFor / oversFor : 0;
 const againstRate = oversAgainst > 0 ? runsAgainst / oversAgainst : 0;

 return Number((forRate - againstRate).toFixed(3));
 }

 /**
 * The one tournament match-set selection, shared by every
 * tournament aggregation (cap leaderboards, MVP table): matches
 * linked to the tournament, excluding super-over records and
 * abandoned / no-result matches.
 */
 static selectTournamentMatches(
 tournamentId: string,
 matches: MatchScorecard[]
): MatchScorecard[] {
 return matches.filter((match) => {
 if (
 match.advancedSettings?.tournamentId !== tournamentId &&
 match.id !== tournamentId
 ) {
 // Match does not belong to this tournament
 return false;
 }

 // Super-over runs and wickets never count in tournament
 // records (ICC convention); the super-over record inherits
 // the tournament link from its parent match.
 if (match.advancedSettings?.isSuperOver) {
 return false;
 }

 // Correctness audit finding 8 (2026-11-11): an abandoned /
 // no-result match officially never happened — standings()
 // already excludes it from NRR, so its partial innings must
 // not leak into the cap tables either. (In-progress matches
 // still count live; only the abandoned partial is excluded.)
 if (match.status === 'ABANDONED' || match.resultType === 'NO_RESULT') {
 return false;
 }

 return true;
 });
 }

 static generateLeaderboard(
 tournamentId: string,
 matches: MatchScorecard[]
): {
 battingLeaders: BattingLeader[];
 bowlingLeaders: BowlingLeader[];
 } {
 const battingMap = new Map<string, BattingLeader>();
 const bowlingMap = new Map<string, BowlingLeader>();

 for (const match of NetRunRateEngine.selectTournamentMatches(tournamentId, matches)) {

 const processInnings = (inn: MatchScorecard['firstInnings']) => {
 if (!inn) return;
 const battingTeam = inn.team;
 const bowlingTeam = inn.bowlingTeam;

 // Track dismissed players in this innings. Audit fix M2: a
 // retired-hurt departure also leaves a fall-of-wicket entry but
 // is NOT a dismissal (F1) — counting it understated the batter's
 // tournament average, including for batters who later resumed
 // and finished not out. Exclude entries whose dismissal type
 // (or, for legacy entries, dismissal text) marks them hurt.
 // Bug hunt 2026-11-26 C-L4: dismissal matching is id-first, like
 // the C-7 aggregation keys. Fall-of-wicket entries carry the
 // dismissed batter's positional id (and, on newer records, the
 // stable playerId may be what is stored) — match on either before
 // falling back to names, which only legacy id-less entries use.
 // Name-only matching shared the dismissal flag between two
 // same-named batters in one innings.
 const dismissedIds = new Set<string>();
 const dismissedNames = new Set<string>();
 for (const f of inn.fallOfWickets || []) {
 if (isRetiredHurtFallOfWicket(f)) continue;
 if (f.playerId) dismissedIds.add(f.playerId);
 else dismissedNames.add(playerNameKey(f.player));
 }

 // Batters
 for (let playerIdx = 0; playerIdx < (inn.players || []).length; playerIdx++) {
 const player = inn.players[playerIdx];
 const cleanName = cleanPlayerName(player.name);
 if (!cleanName) continue;
 const nameKey = playerNameKey(cleanName);
 // Bug hunt C-7: aggregate by the stable F9 playerId when the
 // innings record carries one — name-only keying merged two
 // different same-named players (common with short local
 // names) into a single leaderboard row with combined figures.
 // Records without an id (legacy, guests) keep the name key.
 const key = player.playerId ? `pid:${player.playerId}` : `name:${nameKey}`;

 let entry = battingMap.get(key);
 if (!entry) {
 entry = {
 playerId: player.playerId || undefined,
 name: cleanName,
 team: battingTeam,
 innings: 0,
 runs: 0,
 balls: 0,
 fours: 0,
 sixes: 0,
 dotBalls: 0,
 highScore: 0,
 fifties: 0,
 hundreds: 0,
 dismissals: 0,
 average: 0,
 strikeRate: 0,
 };
 battingMap.set(key, entry);
 }

 const wasDismissed =
 dismissedIds.has(player.id) ||
 (player.playerId ? dismissedIds.has(player.playerId) : false) ||
 dismissedNames.has(nameKey);
 // Bug Hunt 6 BH6-53: an innings is counted for everyone who
 // actually batted — including a batter dismissed without
 // facing a ball (run out at the non-striker's end backing up,
 // timed out) or left not out without facing. The old
 // runs/balls-only test gave such a batter no innings, and the
 // finalize filter then dropped his row entirely, so a duck
 // off 0 balls vanished from the tournament table while the
 // career aggregation (correctly) recorded it. The crease
 // indices identify the not-out-without-facing case, exactly
 // as the domain batting card classifies it.
 const atCrease = playerIdx === inn.strikerIdx || playerIdx === inn.nonStrikerIdx;
 if (player.runs > 0 || player.balls > 0 || wasDismissed || atCrease) {
 entry.innings += 1;
 }
 entry.runs += player.runs;
 entry.balls += player.balls;
 entry.fours += player.fours;
 entry.sixes += player.sixes;
 entry.dotBalls += DotBallAnalytics.countBatsmanDotBalls(
 player.dotBalls,
 player.ballLog
);

 if (player.runs > entry.highScore) {
 entry.highScore = player.runs;
 }
 if (player.runs >= 100) {
 entry.hundreds += 1;
 } else if (player.runs >= 50) {
 entry.fifties += 1;
 }
 if (wasDismissed) {
 entry.dismissals += 1;
 }
 }

 // Bowlers
 const bowlersList = inn.bowlers || [];
 for (let bowlerIdx = 0; bowlerIdx < bowlersList.length; bowlerIdx++) {
 const bowler = bowlersList[bowlerIdx];
 const cleanName = cleanPlayerName(bowler.name);
 if (!cleanName) continue;
 // Bug hunt C-7: same playerId-first keying as the batters above.
 const key = bowler.playerId ? `pid:${bowler.playerId}` : `name:${playerNameKey(cleanName)}`;

 let entry = bowlingMap.get(key);
 if (!entry) {
 entry = {
 playerId: bowler.playerId || undefined,
 name: cleanName,
 team: bowlingTeam,
 innings: 0,
 balls: 0,
 runs: 0,
 wickets: 0,
 maidens: 0,
 dotBalls: 0,
 bestWickets: 0,
 bestRuns: 999,
 bestFigures: '0/0',
 economy: 0,
 average: 0,
 strikeRate: 0,
 };
 bowlingMap.set(key, entry);
 }

 if (bowler.ballsBowled > 0) {
 entry.innings += 1;
 }
 entry.balls += bowler.ballsBowled;
 entry.runs += bowler.runs;
 entry.wickets += bowler.wickets;
 entry.maidens += bowler.maidens;
 // Audit fix L2: include the innings' final partial over for the
 // bowler who was mid-over when the innings ended.
 entry.dotBalls += DotBallAnalytics.countBowlerDotBallsFromOvers(
 bowler.overHistory,
 DotBallAnalytics.partialOverLogForBowler(inn, bowlerIdx)
);

 if (
 bowler.wickets > entry.bestWickets ||
 (bowler.wickets === entry.bestWickets && bowler.runs < entry.bestRuns)
) {
 entry.bestWickets = bowler.wickets;
 entry.bestRuns = bowler.runs;
 entry.bestFigures = `${bowler.wickets}/${bowler.runs}`;
 }
 }
 };

 processInnings(match.firstInnings);
 processInnings(match.secondInnings);
 }

 // Finalize Batting stats
 const battingLeaders = Array.from(battingMap.values())
 // BH6-53: the row survives on having batted (innings > 0),
 // not on having scored or faced — a 0-off-0 dismissal is a
 // real innings with a real duck.
 .filter((b) => b.innings > 0)
 .map((b) => {
 b.strikeRate = strikeRate(b.runs, b.balls);
 b.average =
 b.dismissals > 0 ? Number((b.runs / b.dismissals).toFixed(2)) : b.runs;
 return b;
 });

 battingLeaders.sort((a, b) => {
 if (b.runs !== a.runs) return b.runs - a.runs;
 if (b.strikeRate !== a.strikeRate) return b.strikeRate - a.strikeRate;
 return a.name.localeCompare(b.name);
 });

 // Finalize Bowling stats
 const bowlingLeaders = Array.from(bowlingMap.values())
 .filter((b) => b.balls > 0 || b.wickets > 0)
 .map((b) => {
 b.economy = economyRate(b.runs, b.balls);
 b.average =
 b.wickets > 0 ? Number((b.runs / b.wickets).toFixed(2)) : 0;
 b.strikeRate =
 b.wickets > 0 ? Number((b.balls / b.wickets).toFixed(1)) : 0;
 return b;
 });

 bowlingLeaders.sort((a, b) => {
 if (b.wickets !== a.wickets) return b.wickets - a.wickets;
 if (a.economy !== b.economy) return a.economy - b.economy;
 return a.name.localeCompare(b.name);
 });

 return { battingLeaders, bowlingLeaders };
 }
}
