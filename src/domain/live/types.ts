import type { CommentaryKind } from './commentary';

/**
 * Live Spectating — public snapshot types (feature approved 2026-11-25).
 *
 * A snapshot is a compact, self-contained, PUBLIC view of one live match,
 * built from the local MatchScorecard + ball events by
 * buildLiveSnapshot() and published to Firestore `live_matches/{matchId}`
 * by LivePublishService. Viewers (no sign-in) render everything from this
 * one document, so nothing here may carry private data (no user emails,
 * no sync metadata) — names, scores and ball events only.
 */

export interface LiveBatterLine {
  name: string;
  /** Phase 1 (Player ID): stable saved-team id of the batter when
   * the innings record carries one. Absent for legacy/guest
   * players — consumers match by `playerId ?? name`. */
  playerId?: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  /** Strike rate (runs × 100 / balls); 0 when no balls faced. */
  sr: number;
  out: boolean;
  dismissalText?: string;
}

export interface LiveBowlerLine {
  name: string;
  /** Phase 1 (Player ID): stable saved-team id when known
   * (see LiveBatterLine.playerId). */
  playerId?: string;
  oversText: string;
  ballsBowled: number;
  maidens: number;
  runs: number;
  wickets: number;
  /** Economy rate (runs per over); 0 when no balls bowled. */
  econ: number;
}

/** Extras breakdown for one innings (schema v2). */
export interface LiveExtrasBreakdown {
  total: number;
  wides: number;
  noBalls: number;
  byes: number;
  legByes: number;
  penalties: number;
}

export interface LiveFallOfWicket {
  /** Team score at which the wicket fell. */
  score: number;
  /** Wicket number (1-based). */
  wicket: number;
  /** Broadcast over notation, e.g. "3.4". */
  overText: string;
  player: string;
  /** Phase 1 (Player ID): the dismissed batter's STABLE saved-team
   * id, resolved through the innings Player record. (The domain
   * FallOfWicket.playerId is POSITIONAL and is never copied here.)
   * Absent when the batter has no stable identity. */
  playerId?: string;
}

export interface LivePartnership {
  batter1: string;
  batter2: string;
  /** Phase 1 (Player ID): stable saved-team ids of the pair when
   * the domain Partnership carries them. */
  batter1Id?: string;
  batter2Id?: string;
  runs: number;
  balls: number;
  /** True for the unbroken partnership of the innings in progress. */
  active: boolean;
}

/** Phase 2: one batter's runs split by over (Manhattan source). */
export interface LiveBatterOvers {
  name: string;
  /** Phase 1 (Player ID): stable saved-team id of the batter whose
   * spell this is, when the ball payloads carried the stamp. */
  playerId?: string;
  /** Runs credited to the batter in each over of the innings,
   * index 0 = over 1; length = overs the innings lasted. */
  runsByOver: number[];
}

/** Phase 4 (Wagon Wheel): one batter's runs by semantic shot zone
 * (domain/cricket/wagonWheel.ts) for an innings. Only batters with
 * at least one zoned shot appear. */
export interface LiveWagonBatter {
  name: string;
  /** Phase 1 (Player ID): stable saved-team id of the batter whose
   * spell this is, when the ball payloads carried the stamp. */
  playerId?: string;
  /** Runs off the bat per zone, always length 8 (zone index =
   * semantic zone: 0 Third Man … 7 Fine Leg). */
  runsByZone: number[];
  /** Zoned deliveries per zone, always length 8. */
  shotsByZone: number[];
  /** Number of zoned deliveries the batter faced. */
  shots: number;
}

export type LiveKeyMomentKind =
  | 'wicket'
  | 'fifty'
  | 'hundred'
  | 'team100'
  | 'team200'
  | 'fivefer'
  | 'other';

/** Phase 2: one highlight of an innings (wicket, milestone, team
 * landmark), in chronological order. */
export interface LiveKeyMoment {
  /** Broadcast over notation of the ball it happened on, e.g. "16.3". */
  overText: string;
  kind: LiveKeyMomentKind;
  text: string;
}

export interface LiveInningsSummary {
  inningsNumber: number;
  team: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  oversText: string;
  ballsBowled: number;
  batting: LiveBatterLine[];
  bowling: LiveBowlerLine[];
  /** Schema v2: extras breakdown (absent on v1 documents). */
  extras: LiveExtrasBreakdown;
  /** Schema v2: fall of wickets in order (absent on v1 documents). */
  fallOfWickets: LiveFallOfWicket[];
  /** Schema v2: partnerships, the live one last with active=true
   * (absent on v1 documents). */
  partnerships: LivePartnership[];
  /** Schema v2: named players who have not batted, in batting
   * order (absent on v1 documents). */
  yetToBat: string[];
  /** Schema v2: the FULL ball-by-ball feed of this innings,
   * chronological, capped at the most recent 400 items (absent on
   * v1 documents). */
  feed: LiveFeedItem[];
  /** Schema v2: per-over summaries of this innings (absent on v1
   * documents). */
  overs: LiveOverSummary[];
  /** Phase 2: the BATTING team's win probability (the shared
   * predictor's 2..98 scale) at each COMPLETED over end of the
   * innings — index 0 = after over 1. Chase values come from the
   * chase model; Phase 2.3 added innings-1 values from the
   * innings-1 model — both are the batting side's share of the
   * same scale, so the Graphs worm reads continuously across the
   * innings break. Null when no over has completed yet, when the
   * model declines (Super Over, >50-over match), and absent
   * entirely on documents published before Phase 2. */
  winPctByOver: number[] | null;
  /** Phase 2: per-batter runs by over for the batsman Manhattan;
   * only batters who faced a ball. Null when no ball was bowled in
   * the innings; absent on pre-Phase-2 documents. */
  batterOvers: LiveBatterOvers[] | null;
  /** Phase 2: wickets, milestones and team landmarks of the
   * innings, chronological. Null when nothing notable happened
   * yet; absent on pre-Phase-2 documents. */
  keyMoments: LiveKeyMoment[] | null;
  /** Phase 4 (Wagon Wheel): per-batter shot-zone runs for the
   * innings. Null when no zoned shot was recorded; absent entirely
   * on documents published before Phase 4. */
  wagon?: LiveWagonBatter[] | null;
}

/** One compact points-table row (schema v2). */
export interface LivePointsTableRow {
  team: string;
  played: number;
  won: number;
  lost: number;
  tied: number;
  points: number;
  /** Net run rate, rounded to 3 decimals by the publisher. */
  nrr: number;
}

export interface LiveSquads {
  teamA: string[];
  teamB: string[];
}

export type LiveFeedKind = 'wicket' | 'six' | 'four' | 'normal';

export interface LiveFeedItem {
  /** Broadcast over notation, e.g. "16.3" (over.ball, legal balls only). */
  overText: string;
  text: string;
  kind: LiveFeedKind;
  /** Event timestamp (epoch ms) from the scoring device. */
  ts: number;
  /** Phase 2.3: broadcast-style auto commentary for this ball
   * (domain/live/commentary), English and Bengali. Published only
   * on the CURRENT innings' feed items — completed innings' feeds
   * and pre-Phase-2.3 documents carry neither key. */
  commentaryEn?: string;
  commentaryBn?: string;
  /** Phase 2.3: the commentary entry's kind (four/six/wicket/
   * milestone/wide/noball/runs/dot) — richer than the feed kind
   * above, which cannot express milestones or extras. */
  commentaryKind?: CommentaryKind;
  /** Phase 2.3: the over-end commentary summary that followed this
   * ball (present only on the ball that completed an over, and on
   * the innings' last ball when it closed the innings). */
  commentaryOverEndEn?: string;
  commentaryOverEndBn?: string;
}

export interface LiveOverSummary {
  /** 1-based over number within the innings. */
  over: number;
  runs: number;
  wickets: number;
  /** Ball tokens in delivery order, e.g. ["1","wd","4","W"]. */
  balls: string[];
  /** Name of the bowler who bowled this over, stamped from the
   * first ball event of the over; null when the over has no ball
   * events (a row created only by a penalty award). Absent entirely
   * on documents published before this field shipped — the viewer
   * must render the row without a name then. */
  bowler: string | null;
}

export interface LiveCurrentState {
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  oversText: string;
  ballsBowled: number;
  /** Chase target (runs to win) in the 2nd innings, else null. */
  target: number | null;
  /** Phase 3.2 (Umpire view): the match's total over allocation
   * per innings, so glanceable surfaces can compute balls
   * remaining in innings 1 (the chase publishes `ballsLeft`
   * directly). Nested inside `current` — the live document's
   * top-level keys are rules-capped, nested fields are free.
   * Absent when the scorecard carries no sane allocation, and on
   * every document published before Phase 3.2 — consumers treat
   * absence as "unknown", never as 0. */
  totalOvers?: number;
  crr: number;
  reqRate: number | null;
  runsNeeded: number | null;
  ballsLeft: number | null;
  striker: LiveBatterLine | null;
  nonStriker: LiveBatterLine | null;
  bowler: LiveBowlerLine | null;
  /** Phase 1 (Player ID): stable saved-team ids of the two crease
   * batters and the current bowler, copied from the innings
   * records. The nested lines above carry the same ids; these
   * top-level keys let the viewer key crease state directly.
   * Absent when a record has no stable identity — consumers match
   * by `playerId ?? name`. */
  strikerPlayerId?: string;
  nonStrikerPlayerId?: string;
  bowlerPlayerId?: string;
  /** Last 10 ball tokens of the current innings, chronological. */
  recentBalls: string[];
  /** Last 30 balls of the current innings, newest first. */
  feed: LiveFeedItem[];
  overs: LiveOverSummary[];
  /** Batting team's win probability 2..98 — the chase model in
   * innings 2, the innings-1 model in innings 1 (Phase 2.3).
   * Null when the model declines (completed match, Super Over
   * first innings, >50-over match). */
  winPct: number | null;
}

export interface LiveMatchSnapshot {
  schemaVersion: 2;
  matchId: string;
  status: 'live' | 'completed';
  teamA: string;
  teamB: string;
  tournamentName: string | null;
  venue: string | null;
  /** Schema v2: both squads' player names, null when either squad
   * is unknown (absent entirely on v1 documents). */
  squads: LiveSquads | null;
  /** Schema v2: tournament points table at publish time, null for
   * non-tournament matches (absent entirely on v1 documents). */
  pointsTable: LivePointsTableRow[] | null;
  /** "T20" for 20 overs, "ODI · 50 overs" for 50, else "N overs". */
  formatLabel: string;
  tossText: string | null;
  innings: LiveInningsSummary[];
  current: LiveCurrentState | null;
  /** One-line headline for home cards, e.g. "PASASH need 41 off 21 balls". */
  statusLine: string;
  resultText: string | null;
  /** ISO timestamp of when the broadcast went live. The builder
   * seeds it with scorecard.createdAt; LivePublishService stamps
   * the first Go Live publish over it (rules hasOnly has no
   * liveStartedAtMs field yet, so startedAt carries it). */
  startedAt: string;
}

/** The Firestore document: the snapshot plus ownership + publish time. */
export interface LiveMatchDocument extends LiveMatchSnapshot {
  ownerUid: string;
  /** Epoch ms of the last publish (client clock; ordering hint only). */
  updatedAtMs: number;
}

/**
 * Tournament Centre Phase 1 (2026-12-13): the public tournament
 * snapshot document at live_tournaments/{tournamentId}. One
 * document per published tournament; spectators read it without
 * signing in. Written only by the owning scorer when the
 * tournament's Public Page switch is on; deleted when switched
 * off. Optional fields are OMITTED (never undefined) before the
 * Firestore write — see TournamentPublishService.
 */
export interface LiveTournamentFixture {
  id: string;
  round: number;
  stage: string;
  homeTeam: string;
  awayTeam?: string;
  scheduledAt?: string;
  venue?: string;
  status: 'scheduled' | 'completed';
  winner?: string;
  resultText?: string;
  matchId?: string;
}

export interface LiveTournamentStanding {
  team: string;
  played: number;
  wins: number;
  losses: number;
  ties: number;
  points: number;
  netRunRate: number;
}

export interface LiveTournamentLeader {
  name: string;
  team: string;
  /** Headline value: runs (batting), wickets (bowling), awards (MVP). */
  value: number;
  /** Secondary line, e.g. "SR 142.5" / "Econ 6.20" / "3 awards". */
  detail: string;
}

/**
 * Tournament Centre Phase 4 (2026-12-13): one squad player with
 * their tournament stats summary, merged from the same engines
 * that feed the leaders tables (NetRunRateEngine leaderboards +
 * MvpEngine) — no separate stat definitions. Optional blocks are
 * OMITTED when the player has no such record yet.
 */
export interface LiveTournamentPlayer {
  name: string;
  /** Stable F9 playerId when known; omitted for name-only records. */
  playerId?: string;
  captain?: boolean;
  /** Tournament matches the player appeared in (squad or innings). */
  matches: number;
  batting?: {
    innings: number;
    runs: number;
    highScore: number;
    average: number;
    strikeRate: number;
    fifties: number;
    hundreds: number;
    fours: number;
    sixes: number;
  };
  bowling?: {
    innings: number;
    wickets: number;
    bestFigures: string;
    economy: number;
    average: number;
  };
  /** Man-of-the-Match awards in this tournament, when > 0. */
  momAwards?: number;
}

export interface LiveTournamentSquad {
  team: string;
  captain?: string;
  manager?: string;
  players: LiveTournamentPlayer[];
}

export interface LiveTournamentDocument {
  schemaVersion: 1;
  tournamentId: string;
  ownerUid: string;
  name: string;
  format: string;
  matchOvers: number;
  teams: string[];
  fixtures: LiveTournamentFixture[];
  standings: LiveTournamentStanding[];
  leaders: {
    batting: LiveTournamentLeader[];
    bowling: LiveTournamentLeader[];
    mvp: LiveTournamentLeader[];
  };
  /**
   * Phase 4: per-team squads with player stats. Optional and
   * omitted entirely when no squad data exists (snapshots
   * published before Phase 4, or tournaments with no saved
   * teams and no played matches) — the Centre renders its
   * graceful no-squads state then.
   */
  squads?: LiveTournamentSquad[];
  champion?: string;
  /** Epoch ms of the last publish (client clock; display hint). */
  updatedAtMs: number;
}
