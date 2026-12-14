export type TournamentFormat = 'knockout' | 'league';

export type TournamentStage =
 | 'league'
 | 'knockout'
 | 'qualifier1'
 | 'eliminator'
 | 'qualifier2'
 | 'final';

export type FixtureResultType = 'WIN' | 'TIE' | 'NO_RESULT';

export interface TournamentFixture {
 id: string;
 round: number;
 homeTeam: string;
 awayTeam?: string; // If undefined, homeTeam receives a bye
 winner?: string;
 loser?: string;
 resultType?: FixtureResultType;
 isTie: boolean;
 stage: TournamentStage;
 matchId?: string; // Optional linked match
 resultText?: string;
 /** Tournament Centre Phase 1 (2026-12-13): optional scheduled
  * start (ISO string) shown on the public fixtures list.
  * Absent on fixtures created before scheduling existed. */
 scheduledAt?: string;
 /** Optional venue/ground name for the public fixtures list. */
 venue?: string;
}

export interface TournamentStanding {
 team: string;
 played: number;
 wins: number;
 ties: number;
 losses: number;
 points: number;
 runsFor: number;
 ballsFor: number;
 runsAgainst: number;
 ballsAgainst: number;
 netRunRate: number;
}

export interface Tournament {
 id: string;
 userId?: string;
 name: string;
 format: TournamentFormat;
 teams: string[];
 fixtures: TournamentFixture[];
 createdAt: string;
 updatedAt?: string;
 leagueMeetings: number;
 matchOvers: number;
 champion?: string;
 /** Tournament Centre Phase 1 (2026-12-13): when true, a public
  * snapshot is published to live_tournaments/{id} for spectators.
  * Default/absent = private (no public page). */
 publicPage?: boolean;
 syncStatus?: 'SYNCED' | 'PENDING' | 'LOCAL_ONLY';
}

export interface BattingLeader {
 playerId?: string;
 name: string;
 team: string;
 innings: number;
 runs: number;
 balls: number;
 fours: number;
 sixes: number;
 dotBalls: number;
 highScore: number;
 fifties: number;
 hundreds: number;
 dismissals: number;
 average: number;
 strikeRate: number;
}

export interface MvpEntry {
 /** Stable F9 playerId when the award record carries one; null for legacy name-only awards. */
 playerId: string | null;
 name: string;
 /** The player's team in this tournament (majority across their award matches, latest on a tie). */
 team: string;
 /** Man-of-the-Match awards won in this tournament. */
 awards: number;
 /** Ids of the matches this player won the award in (one per award). */
 matchIds: string[];
 /** Batting runs summed across the player's MoM performances (0 for legacy name-only awards). */
 totalRuns: number;
 /** Wickets summed across the player's MoM performances (0 for legacy name-only awards). */
 totalWickets: number;
 /**
 * Sum of the MoM engine's own per-match impact score
 * (momStats.finalScore, falling back to momStats.points) across
 * the player's awards. Tiebreak only — not a separate points
 * system.
 */
 totalImpact: number;
}

export interface BowlingLeader {
 playerId?: string;
 name: string;
 team: string;
 innings: number;
 balls: number;
 runs: number;
 wickets: number;
 maidens: number;
 dotBalls: number;
 bestWickets: number;
 bestRuns: number;
 bestFigures: string;
 economy: number;
 average: number;
 strikeRate: number;
}
