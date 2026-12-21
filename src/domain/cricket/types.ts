import type { TeamPlayer } from '../teams/playerIdentity';

export type BattingHand = 'Right-hand Batsman' | 'Left-hand Batsman' | string;

export type DismissalType =
 | 'Bowled'
 | 'Caught'
 | 'LBW'
 | 'Run Out'
 | 'Stumped'
 | 'Hit Wicket'
 | 'Hit the Ball Twice'
 | 'Retired Out'
 | 'Retired Hurt'
 | 'Retire Out'
 | 'Retire Hurt'
 | 'Obstructing the Field'
 | 'Timed Out';

export type ExtraType = 'wide' | 'no_ball' | 'bye' | 'leg_bye' | 'penalty';

export type BallEventType =
 | 'run'
 | 'boundary'
 | 'six'
 | 'wide'
 | 'no_ball'
 | 'bye'
 | 'leg_bye'
 | 'wicket'
 | 'penalty';

export type MatchStatus = 'PENDING' | 'ONGOING' | 'COMPLETED' | 'ABANDONED';

export type TossDecision = 'Batting' | 'Bowling';

export interface BallInput {
  runsScored: number;
  isWide?: boolean;
  isNoBall?: boolean;
  isByes?: boolean;
  isLegByes?: boolean;
  isWicket?: boolean;
  dismissalType?: DismissalType;
  fielderName?: string;
  newBatsmanName?: string;
  /** Phase 1 (Player ID): stable saved-team id of the incoming
   * batter when the scorer selected one explicitly. Absent = the
   * engine falls back to the squad name lookup (legacy behaviour). */
  newBatsmanId?: string;
  /** Incoming batter's batting hand, collected by the wicket
   * flow's RHB/LHB toggle. Absent = the created record keeps the
   * placeholder default (legacy behaviour: every incoming batter
   * was recorded Right-hand, which mis-set the wagon-wheel
   * orientation for left-handers). */
  newBatsmanHand?: BattingHand;
  isStrikerOut?: boolean;
  /** Bug hunt 2026-11-26 C-M6: set on the stored ballInput when the
   * delivery carried a Retired Hurt conversion, so replaying the log
   * reproduces it. Never set by UI callers directly. */
  isRetiredHurt?: boolean;
  /** Wagon Wheel (Phase 4): semantic shot zone 0–7 (see
   * domain/cricket/wagonWheel.ts), recorded only when the scorer
   * picked a direction for a ball played off the bat. Absent =
   * no zone recorded; every consumer must treat it that way. */
  shotZone?: number;
  /** Bug Hunt 7 (2026-12-08): an EDIT explicitly removing the
   * recorded zone (the edit modal's chip toggle-off). Distinct
   * from an absent shotZone, which PRESERVES the stored zone —
   * before this flag there was no UI path that could clear a
   * mis-tapped zone at all. Honoured by editHistoricalBall only. */
  clearShotZone?: boolean;
}

export interface Player {
 id: string;
 /** F9-β3: stable saved-team identity when known (optional; legacy
  *  and guest players have none). The positional `id` is unchanged. */
 playerId?: string;
 name: string;
 player?: string;
 battingHand: BattingHand;
 battingPosition?: string;
 role?: string;
 runs: number;
 balls: number;
 fours: number;
 sixes: number;
 dotBalls: number;
 ballLog: string[];
 bowlersFaced: Record<string, number>;
 runsVsBowler: Record<string, number>;
 isDismissed: boolean;
 isOut?: boolean;
 dismissalText?: string;
 dismissal?: string;
 dismissalInfo?: string;
 dismissalType?: DismissalType;
 fielderName?: string;
 fielder?: string;
 bowler?: string;
 strikeRate?: number | string;
}

export interface OverHistoryRecord {
 overNumber: number;
 log: string[];
 isOngoing?: boolean;
}

export interface Bowler {
 id: string;
 /** F9-β3: stable saved-team identity when known (see Player). */
 playerId?: string;
 name: string;
 ballsBowled: number;
 maidens: number;
 runs: number;
 wickets: number;
 overHistory: OverHistoryRecord[];
 bowlingStyle?: string;
 overs?: number | string;
 noBalls?: number;
 wides?: number;
 dotBalls?: number;
 /** Bowler retired hurt/injured mid-over (2026-12-21 long-press
  * menu). Flag only: reselection later is allowed with a UI
  * reminder; consecutive-over law still enforced separately. */
 retiredHurt?: boolean;
}

export interface FallOfWicket {
 score: number;
 wicket: number;
 over: string; // e.g."3.4"
 player: string;
 /** Innings-positional id of the dismissed batter (Player.id at the time). */
 playerId?: string;
 dismissalType?: DismissalType;
 dismissal?: string;
 fielder?: string;
 bowler?: string;
 /** Innings-positional id of the credited bowler (Bowler.id at the time). */
 bowlerId?: string;
}

export interface Partnership {
 batter1: string;
 batter2: string;
 /** Phase 1 (Player ID): stable saved-team ids of the pair when
  *  known (optional; legacy/guest partnerships carry names only). */
 batter1Id?: string;
 batter2Id?: string;
 runs: number;
 balls: number;
}

export type BowlingLimitMode = 'international' | 'default' | 'custom';

export interface AdvancedSettings {
  players: number;
  noBall: boolean;
  noBallReball: boolean;
  noBallRun: number;
  wideBall: boolean;
  wideReball: boolean;
  wideRun: number;
  isManualLimitEnabled: boolean;
  manualOverLimit: number;
  bowlingLimitMode?: BowlingLimitMode;
  maxOversPerBowler?: number;
  tournamentId?: string;
  fixtureId?: string;
  isSuperOver?: boolean;
  parentMatchId?: string;
  superOverMatchId?: string;
  superOverWinner?: string;
  dlsApplied?: boolean;
  dlsRevisedTarget?: number;
  dlsRevisedOvers?: number;
  originalTotalOvers?: number;
  dlsParScore?: number;
  dlsAbandonReason?: string;
  /** Production Readiness 2026-12-16 (A4): resource percentages
   * frozen at DLS apply time. dlsTeam2ResourcePct is CUMULATIVE
   * (each further interruption subtracts its loss from it), so
   * concludeMatchWithDls judges the chase against the resource
   * actually available, never a scratch recompute that revalues
   * an old interruption at today's wickets. */
  dlsTeam1ResourcePct?: number;
  dlsTeam2ResourcePct?: number;
  dlsG50?: number;
  venue?: string;
  groundId?: string;
  location?: MatchLocationMetadata;
  matchType?: string;
  teamASquad?: TeamPlayer[];
  teamBSquad?: TeamPlayer[];
}

export type LocationSource =
  | 'GPS'
  | 'MANUAL'
  | 'MAP_SELECTED'
  | 'AUTO_DETECTED'
  | 'LOCALITY_FALLBACK';

export type NamingSource =
  | 'CONFIRMED_DB'
  | 'PLACES_CRICKET'
  | 'PLACES_INSTITUTION'
  | 'PLACES_MARKET'
  | 'PLACES_PARK'
  | 'LOCALITY_FALLBACK'
  | 'MANUAL';

export interface MatchLocationMetadata {
  latitude: number;
  longitude: number;
  accuracy?: number;
  timestamp?: string;
  source: LocationSource;
  referencePlaceName?: string;
  referenceDistanceMeters?: number;
  isProvisional?: boolean;
  confidenceScore?: number;
}

export interface CricketGround {
  id: string;
  name: string;
  userId?: string;
  latitude: number;
  longitude: number;
  accuracy?: number;
  locationSource?: LocationSource;
  googlePlaceId?: string;
  address?: string;
  createdAt: string;
  updatedAt: string;
  syncStatus?: 'SYNCED' | 'PENDING' | 'LOCAL_ONLY';

  // Smart Detection & Coordinate Separation
  referencePlaceId?: string;
  referencePlaceName?: string;
  referenceLatitude?: number;
  referenceLongitude?: number;
  referenceDistanceMeters?: number;
  isProvisional?: boolean;
  isUserConfirmed?: boolean;
  isUserDefined?: boolean;
  namingSource?: NamingSource;
  confidenceScore?: number;
  detectionRadiusMeters?: number;
}

export type DomainEventType =
 | 'MATCH_CREATED'
 | 'INNINGS_STARTED'
 | 'BALL_SCORED'
 | 'BOWLER_CHANGED'
 | 'STRIKE_SWAPPED'
 | 'BATTER_RETIRED'
 | 'BATTER_RESUMED'
 | 'PENALTY_AWARDED'
 | 'BALL_EDITED'
 | 'UNDO_LAST_ACTION'
 | 'INNINGS_COMPLETED'
 | 'MATCH_COMPLETED'
 | 'DLS_TARGET_APPLIED'
 | 'DLS_RESET'
 | 'PLAYER_RENAMED';

export interface DomainEvent {
 eventId: string;
 matchId: string;
 version: number;
 timestamp: number;
 type: DomainEventType;
 actorId?: string;
 payload: any;
}

export interface InningsData {
 inningsNumber: number;
 team: string;
 bowlingTeam: string;
 totalRuns: number;
 totalWickets: number;
 totalBalls: number;
 oversString: string;
 wideRuns: number;
 nbRuns: number;
 byeRuns: number;
 lbRuns: number;
 penaltyRuns: number;
 penaltyRunsAgainst: number;
 players: Player[];
 bowlers: Bowler[];
 fallOfWickets: FallOfWicket[];
 pastPartnerships: Partnership[];
 currentPartnership: Partnership;
 thisOverLog: string[];
 /**
  * Bug Hunt 6 BH6-50: bowler index responsible for each
  * `thisOverLog` entry, kept parallel by the engine's over-log
  * appends. An over can be split between two bowlers (injury
  * change), and the maiden / over-history attribution at over
  * completion reads this. Optional: innings states persisted
  * before the field existed simply lack it, and the engine
  * falls back to attributing the whole over to the bowler who
  * finished it (the pre-fix behaviour).
  */
 thisOverBowlerIdxs?: number[];
 strikerIdx: number;
 nonStrikerIdx: number;
 currentBowlerIdx: number;
 nextPlayerIdx: number;
 lastCompletedOverBowlerIdx: number;
 isOverComplete: boolean;
 isFreeHit: boolean;
 battingScorecard?: any[];
 bowlingScorecard?: any[];
}

export type MatchResultType = 'WIN' | 'TIE' | 'NO_RESULT' | 'DRAW' | 'IN_PROGRESS';
export type WinMarginType = 'RUNS' | 'WICKETS' | 'NONE';

export interface MatchResultDetails {
 isCompleted: boolean;
 resultType: MatchResultType;
 winner?: string;
 loser?: string;
 marginType: WinMarginType;
 margin: number;
 resultText: string;
 ballsRemaining?: number;
}

export interface MatchScorecard {
 id: string;
 teamA: string;
 teamB: string;
 teamASquad?: TeamPlayer[];
 teamBSquad?: TeamPlayer[];
 tossWinner: string;
 tossDecision: TossDecision;
 totalOvers: number;
 status: MatchStatus;
 currentInnings: number;
 targetScore: number;
 advancedSettings: AdvancedSettings;
 firstInnings?: InningsData;
 secondInnings?: InningsData;
 winner?: string;
 loser?: string;
 result?: string;
 resultType?: MatchResultType;
 superOverMatchId?: string;
 superOverResult?: {
   winner: string;
   resultText: string;
   teamAScore?: string;
   teamBScore?: string;
 };
 marginType?: WinMarginType;
 margin?: number;
 ballsRemaining?: number;
 mom?: string;
 momStats?: {
 playerId?: string;
 name: string;
 team?: string;
 role?: 'Batsman' | 'Bowler' | 'All-rounder' | 'Wicketkeeper';
 runs: number;
 balls: number;
 fours: number;
 sixes: number;
 wickets: number;
 bowlingRuns: number;
 ballsBowled: number;
 points: number;
 finalScore?: number;
 confidence?: number;
 breakdown?: {
   battingImpact: number;
   bowlingImpact: number;
   fieldingImpact: number;
   pressureImpact: number;
   resultImpact: number;
 };
 reason?: string;
 runnerUp?: {
   playerId: string;
   playerName: string;
   team: string;
   role?: 'Batsman' | 'Bowler' | 'All-rounder' | 'Wicketkeeper';
   finalScore: number;
 };
 matchHash?: string;
 };
 venue?: string;
 groundId?: string;
 location?: MatchLocationMetadata;
 createdAt: string;
 updatedAt: string;
 syncStatus?: 'SYNCED' | 'PENDING' | 'CONFLICT' | 'LOCAL_ONLY';
 version?: number;
 lastSyncedAt?: string;
 isConflictBranch?: boolean;
 isPublic?: boolean;
 userId?: string;
 // Phase 3.1a (multi-scorer): additive sharing state. Absent on
 // every pre-sharing record, which behaves exactly as before
 // (owner-only). scorerUids lists co-scorers the owner has
 // admitted (Firestore rules enforce: they may read/update the
 // match but never delete it, change ownership, or edit this
 // list). activeScorerUid is the single-active-scorer claim:
 // exactly one listed scorer holds it at a time and only the
 // holder (or the owner) may score; see domain/cricket/
 // matchSharing.ts for the predicates and firestore.rules for
 // the enforcement. Wave R2: these fields are the LOCAL record
 // shape only — in the cloud they live on the
 // matches/{id}/sharing/state subdocument, never on the match
 // document (whose public reads previously exposed them).
 scorerUids?: string[];
 activeScorerUid?: string | null;
 activeScorerClaimedAt?: string | null;
 // Legacy / derived shapes (Wave P, audit #28): older stored
 // records and a few hand-built callers carry these at the TOP
 // level of the match object instead of inside advancedSettings /
 // the event store. ManOfTheMatchEngine reads them as fallbacks
 // when the canonical fields are absent. They are never written by
 // the current engine — modelled here so a rename of any of them
 // is a compile error instead of silent MoM drift (the engine
 // previously probed them through `as unknown as` casts).
 /** Top-level DLS revised overs on legacy records (canonical:
  * advancedSettings.dlsRevisedOvers). */
 dlsRevisedOvers?: number;
 /** Top-level DLS-applied flag on legacy records (canonical:
  * advancedSettings.dlsApplied). */
 dlsApplied?: boolean;
 /** Extra innings list on multi-innings/derived records, beyond
  * firstInnings/secondInnings. */
 innings?: InningsData[];
 /** Event log attached to derived record shapes (canonical store:
  * the Dexie match_events table / engine.events). */
 events?: DomainEvent[];
}
