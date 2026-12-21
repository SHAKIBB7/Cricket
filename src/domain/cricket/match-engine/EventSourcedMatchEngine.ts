/**
 * EventSourcedMatchEngine — Core Cricket State Machine
 *
 * Implements deterministic cricket scoring, event sourcing, undo,
 * ball-editing, strike rotation, free hits, and rules enforcement.
 */

import {
 Player,
 Bowler,
 InningsData,
 AdvancedSettings,
 DismissalType,
 DomainEvent,
 MatchScorecard,
 TossDecision,
 MatchStatus,
 type BowlingLimitMode,
 MatchResultType,
 MatchResultDetails,
 MatchLocationMetadata,
 BallInput,
 BattingHand,
} from '../types';

export type { BallInput } from '../types';
import { BowlingLimiter } from '../bowling-limiter/BowlingLimiter';
import {
  isBowlerCredited,
  isAllowedOnFreeHit,
  isAllowedOnNoBall,
  isAllowedOnWide,
  isRetiredHurtFallOfWicket,
  dismissalAllowsCompletedRuns,
} from '../dismissals';
import {
 oversString,
 getBattingPosition,
 cleanPlayerName,
 playerNameKey,
} from '../formatters';
import { ManOfTheMatchEngine } from '../analytics/ManOfTheMatchEngine';
import { bowlerMatchupKey } from '../analytics/bowlerMatchup';
import { isRetiredHurt } from '../battingCard';
import {
  MatchEngineMetadata,
  getEngineMetadata,
  getEngineVersion,
  getEngineVersionDisplay,
  getEngineNavigationLabel,
  setEngineMetadata,
  resetEngineMetadata,
  isValidEngineVersion,
} from './engine-metadata';
import { DlsEngine, DlsCalculationResult } from '../dls/DlsEngine';
import { normalizeSquadPlayers } from '../../teams/playerIdentity';
import { canCarryShotZone, normalizeShotZone } from '../wagonWheel';

/**
 * Entropy segment for newly minted match / event ids
 * (Offline-First Phase B4 hardening): crypto.randomUUID()
 * where the platform provides it — the same source
 * newPlayerId already uses — with the historical
 * Math.random + timestamp mix as the fallback for older
 * browsers. Id formats (`match_…`, `ev_…` prefixes and
 * timestamp segments) are unchanged; existing stored ids
 * are never rewritten.
 */
function randomIdToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  }
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

export class EventSourcedMatchEngine {
  /**
   * Authoritative engine metadata reflecting the actual engine implementation.
   */
  public static get METADATA(): MatchEngineMetadata {
    return getEngineMetadata();
  }

  public static get version(): string {
    return getEngineVersion();
  }

  public static getEngineVersion(): string {
    return getEngineVersion();
  }

  public static getEngineVersionDisplay(format?: 'full' | 'short', fallback?: string): string {
    return getEngineVersionDisplay({ format, fallback });
  }

 public id: string;
 public teamA: string;
 public teamB: string;
 public tossWinner: string;
 public tossDecision: TossDecision;
 public totalOvers: number;
 public advancedSettings: AdvancedSettings;
 public currentInningsNumber: number;
 public targetScore: number;
 public status: MatchStatus;
 public venue: string;
 /** F4-A: spectator visibility. Default true (Public Match Center). */
 public isPublic: boolean;
 public groundId?: string;
 public location?: MatchLocationMetadata;
 public createdAt: string;
 public updatedAt: string;
 // Phase 3.1a (multi-scorer): sharing state carried exactly
 // like isPublic/venue — loaded from the scorecard, written
 // back by toScorecard — so a scoring persist cannot strip
 // the co-scorer list or the claim from the record. All
 // optional: engines for unshared matches never set them and
 // toScorecard omits them, keeping those records identical
 // to before. The predicates live in domain/cricket/
 // matchSharing.ts; the engine itself never branches on
 // these fields (replay semantics are unchanged).
 public userId?: string;
 public scorerUids?: string[];
 public activeScorerUid?: string | null;
 public activeScorerClaimedAt?: string | null;
 // Phase 3.1a: uid of the signed-in user acting through this
 // engine instance, stamped onto every NEW event emitEvent
 // creates (DomainEvent.actorId). Null (the default) stamps
 // nothing — anonymous/local scoring produces events byte-
 // identical to before. Replay never re-stamps: fromEvents
 // applies stored events as-is.
 private actorId: string | null = null;

 public firstInnings: InningsData;
 public secondInnings?: InningsData;

 public events: DomainEvent[] = [];
 public snapshots: string[] = []; // JSON snapshots for instant undo
 public maxSnapshots = 60;
 // Correctness audit finding 5 (2026-11-11): monotonic event
 // version source. Never derived from events.length (which
 // shrinks on undo) and never decremented.
 private eventVersionCounter = 0;
 // Production Readiness 2026-12-16 (A8): true while fromEvents
 // replays a stored log. Live-only law enforcement that did not
 // exist when a legacy log was recorded (the split-over bowler
 // restriction) must not refuse history; everything else
 // (terminal guards, defensive run zeroing) applies in replay too.
 private isReplaying = false;

 /** A3: terminal matches refuse every scoring mutator. Rename,
  * historical edit, shot-zone annotation and undo stay legal —
  * they are corrections, not new play. */
 private get isTerminal(): boolean {
  return this.status === 'COMPLETED' || this.status === 'ABANDONED';
 }

  get maxOversPerBowler(): number {
    // Audit fix L8: delegate to the same BowlingLimiter-based
    // computation enforcement uses. The old formula ignored the
    // limiter modes entirely (e.g. a 6-over match reported 2 while
    // enforcement allowed 4 under the under-10 default rule).
    return this.getMaxBowlerLimit();
  }

 constructor(config: {
 id?: string;
 teamA: string;
 teamB: string;
 tossWinner: string;
 tossDecision: TossDecision;
 totalOvers: number;
 advancedSettings?: Partial<AdvancedSettings>;
 strikerName?: string;
 nonStrikerName?: string;
 bowlerName?: string;
 // Phase 1 (Player ID): stable ids of the SELECTED innings-1
 // openers/bowler when the caller knows them. Forwarded to
 // createEmptyInnings as openerIds and stamped onto the
 // MATCH_CREATED payload so fromEvents replay restores them;
 // absent ids keep the legacy squad name lookup exactly.
 strikerPlayerId?: string;
 nonStrikerPlayerId?: string;
 bowlerPlayerId?: string;
 strikerHand?: BattingHand;
 nonStrikerHand?: BattingHand;
 venue?: string;
 isPublic?: boolean;
 // Phase 3.1a: sharing state + acting-user stamp (all
 // optional; see the field declarations).
 userId?: string;
 scorerUids?: string[];
 activeScorerUid?: string | null;
 activeScorerClaimedAt?: string | null;
 actorId?: string | null;
 groundId?: string;
 location?: MatchLocationMetadata;
 firstInnings?: InningsData;
 secondInnings?: InningsData;
 currentInnings?: number;
 targetScore?: number;
 status?: MatchStatus;
 events?: DomainEvent[];
 }) {
 this.id = config.id || `match_${Date.now()}_${randomIdToken()}`;
 this.teamA = config.teamA.trim() || '';
 this.teamB = config.teamB.trim() || '';
 // Bug hunt C-9: teamA/teamB are trimmed above but tossWinner was
 // stored raw, so a legacy/imported record whose toss winner
 // differs only in case or padding failed the strict-equality
 // batting-first decision below and silently batted the wrong
 // side first. Normalise: trim, then snap to the canonical
 // (trimmed) team name on a case-insensitive match.
 const rawTossWinner = (config.tossWinner || '').trim();
 this.tossWinner =
  this.teamA && rawTossWinner.toLowerCase() === this.teamA.toLowerCase()
   ? this.teamA
   : this.teamB && rawTossWinner.toLowerCase() === this.teamB.toLowerCase()
    ? this.teamB
    : rawTossWinner;
 this.tossDecision = (config.tossDecision as TossDecision) || 'Batting';
 this.totalOvers = config.advancedSettings?.isSuperOver ? 1 : Math.max(1, config.totalOvers || 6);
 this.venue = config.venue || '';
 this.isPublic = config.isPublic ?? true;
 // Phase 3.1a: sharing carriage + actor stamp (see fields).
 if (config.userId !== undefined) this.userId = config.userId;
 if (config.scorerUids !== undefined) this.scorerUids = [...config.scorerUids];
 if (config.activeScorerUid !== undefined) this.activeScorerUid = config.activeScorerUid;
 if (config.activeScorerClaimedAt !== undefined) this.activeScorerClaimedAt = config.activeScorerClaimedAt;
 this.actorId = config.actorId ?? null;
 this.groundId = config.groundId || config.advancedSettings?.groundId;
 this.location = config.location || config.advancedSettings?.location;
 this.status = 'ONGOING';
 this.createdAt = new Date().toISOString();
 this.updatedAt = new Date().toISOString();
 this.currentInningsNumber = 1;
 this.targetScore = 0;

 const effectiveBowlingMode = BowlingLimiter.resolveMode(
  this.totalOvers,
  config.advancedSettings?.bowlingLimitMode,
  config.advancedSettings?.isManualLimitEnabled
 );
 const effectiveMaxOvers = BowlingLimiter.calculateMaxOvers(this.totalOvers, {
  mode: effectiveBowlingMode,
  customMaxOvers: config.advancedSettings?.maxOversPerBowler ?? config.advancedSettings?.manualOverLimit,
  isManualLimitEnabled: effectiveBowlingMode === 'custom' || config.advancedSettings?.isManualLimitEnabled,
 });

 this.advancedSettings = {
  players: 11,
  noBall: true,
  noBallReball: true,
  noBallRun: 1,
  wideBall: true,
  wideReball: true,
  wideRun: 1,
  isManualLimitEnabled: effectiveBowlingMode === 'custom',
  manualOverLimit: effectiveMaxOvers,
  originalTotalOvers: config.advancedSettings?.originalTotalOvers || this.totalOvers,
  ...config.advancedSettings,
  bowlingLimitMode: effectiveBowlingMode,
  maxOversPerBowler: effectiveMaxOvers,
 };

 // F9-β3: squads may arrive as legacy name strings (stored scorecards,
 // old setup payloads) — normalise to TeamPlayer[] once, here, so every
 // engine path (constructor, chase, fromScorecard) sees objects.
 if (this.advancedSettings.teamASquad) {
  this.advancedSettings.teamASquad = normalizeSquadPlayers(this.advancedSettings.teamASquad);
 }
 if (this.advancedSettings.teamBSquad) {
  this.advancedSettings.teamBSquad = normalizeSquadPlayers(this.advancedSettings.teamBSquad);
 }

 // Determine initial batting and bowling teams from toss
 let initialBattingTeam = this.teamA;
 let initialBowlingTeam = this.teamB;

 if (this.tossWinner === this.teamA) {
 if (this.tossDecision === 'Bowling') {
 initialBattingTeam = this.teamB;
 initialBowlingTeam = this.teamA;
 }
 } else {
 if (this.tossDecision === 'Batting') {
 initialBattingTeam = this.teamB;
 initialBowlingTeam = this.teamA;
 }
 }

  if (config.targetScore !== undefined) {
    this.targetScore = config.targetScore;
  }
  if (config.status !== undefined) {
    this.status = config.status;
  }
  if (config.currentInnings !== undefined) {
    this.currentInningsNumber = config.currentInnings;
  }

  if (config.firstInnings) {
    this.firstInnings = JSON.parse(JSON.stringify(config.firstInnings));
  } else {
    this.firstInnings = this.createEmptyInnings(
      1,
      initialBattingTeam,
      initialBowlingTeam,
      config.strikerName,
      config.nonStrikerName,
      config.bowlerName,
      config.strikerHand,
      config.nonStrikerHand,
      {
        strikerPlayerId: config.strikerPlayerId,
        nonStrikerPlayerId: config.nonStrikerPlayerId,
        bowlerPlayerId: config.bowlerPlayerId,
      }
    );
  }

  if (config.secondInnings) {
    this.secondInnings = JSON.parse(JSON.stringify(config.secondInnings));
  }

  if (Array.isArray(config.events) && config.events.length > 0) {
    this.events = [...config.events];
    // Seed the monotonic counter past every restored version
    // so new events can never reuse one (finding 5).
    this.eventVersionCounter = this.events.reduce(
      (max, e) => Math.max(max, e.version || 0),
      0
    );
  } else {
    this.emitEvent('MATCH_CREATED', {
      id: this.id,
      teamA: this.teamA,
      teamB: this.teamB,
      tossWinner: this.tossWinner,
      tossDecision: this.tossDecision,
      totalOvers: this.totalOvers,
      advancedSettings: this.advancedSettings,
      strikerName: config.strikerName,
      nonStrikerName: config.nonStrikerName,
      bowlerName: config.bowlerName,
      ...(config.strikerPlayerId ? { strikerPlayerId: config.strikerPlayerId } : {}),
      ...(config.nonStrikerPlayerId ? { nonStrikerPlayerId: config.nonStrikerPlayerId } : {}),
      ...(config.bowlerPlayerId ? { bowlerPlayerId: config.bowlerPlayerId } : {}),
      strikerHand: config.strikerHand,
      nonStrikerHand: config.nonStrikerHand,
      venue: this.venue,
      groundId: this.groundId,
      location: this.location,
    });
  }
 }

 /**
 * Factory method to create a match in Chase Mode (starts directly in 2nd innings)
 */
 public static createChaseMatch(config: {
 id?: string;
 chasingTeam: string;
 defendingTeam: string;
 targetScore: number;
 totalOvers: number;
 strikerName?: string;
 nonStrikerName?: string;
 bowlerName?: string;
 strikerPlayerId?: string;
 nonStrikerPlayerId?: string;
 bowlerPlayerId?: string;
 strikerHand?: BattingHand;
 nonStrikerHand?: BattingHand;
 venue?: string;
 isPublic?: boolean;
 groundId?: string;
 location?: MatchLocationMetadata;
 advancedSettings?: Partial<AdvancedSettings>;
 }): EventSourcedMatchEngine {
 const chasingTeam = config.chasingTeam.trim() || '';
 const defendingTeam = config.defendingTeam.trim() || '';
 const targetScore = Math.max(1, config.targetScore || 100);
 const totalOvers = Math.max(1, config.totalOvers || 6);

 const engine = new EventSourcedMatchEngine({
 id: config.id,
 teamA: chasingTeam,
 teamB: defendingTeam,
 tossWinner: chasingTeam,
 tossDecision: 'Batting',
 totalOvers,
 venue: config.venue,
 isPublic: config.isPublic,
 groundId: config.groundId,
 location: config.location,
 advancedSettings: {
 ...config.advancedSettings,
 matchType: 'CHASE',
 },
 });

 engine.targetScore = targetScore;
 engine.currentInningsNumber = 2;

 // 1st innings is recorded as defending team score that set the target
 engine.firstInnings = {
 ...engine.createEmptyInnings(1, defendingTeam, chasingTeam),
 totalRuns: targetScore - 1,
 totalWickets: 0,
 totalBalls: totalOvers * 6,
 oversString: `${totalOvers}.0`,
 };

 // 2nd innings is the chasing team actively batting
 engine.secondInnings = engine.createEmptyInnings(
 2,
 chasingTeam,
 defendingTeam,
 config.strikerName,
 config.nonStrikerName,
 config.bowlerName,
 config.strikerHand,
 config.nonStrikerHand,
 {
  strikerPlayerId: config.strikerPlayerId,
  nonStrikerPlayerId: config.nonStrikerPlayerId,
  bowlerPlayerId: config.bowlerPlayerId,
 }
);

  engine.emitEvent('INNINGS_STARTED', {
  inningsNumber: 2,
  battingTeam: chasingTeam,
  defendingTeam,
  targetScore,
  totalOvers,
  isChaseMode: true,
  strikerName: config.strikerName,
  nonStrikerName: config.nonStrikerName,
  bowlerName: config.bowlerName,
  ...(config.strikerPlayerId ? { strikerPlayerId: config.strikerPlayerId } : {}),
  ...(config.nonStrikerPlayerId ? { nonStrikerPlayerId: config.nonStrikerPlayerId } : {}),
  ...(config.bowlerPlayerId ? { bowlerPlayerId: config.bowlerPlayerId } : {}),
  strikerHand: config.strikerHand,
  nonStrikerHand: config.nonStrikerHand,
  venue: config.venue,
  groundId: config.groundId,
  location: config.location,
  advancedSettings: config.advancedSettings,
  });

 return engine;
 }

 /**
  * Factory method to create a Super Over tie-breaker match.
  * Standard ICC Rules: 1 over per side, maximum 2 wickets per side.
  * Team batting second in main match typically bats first in Super Over.
  */
 public static createSuperOverMatch(config: {
  parentMatch: MatchScorecard;
  strikerName?: string;
  nonStrikerName?: string;
  bowlerName?: string;
 }): EventSourcedMatchEngine {
  const parent = config.parentMatch;
  const teamBattingFirst = parent.secondInnings?.team || parent.teamB;
  const teamBowlingFirst = parent.firstInnings?.team || parent.teamA;

  const engine = new EventSourcedMatchEngine({
   id: `${parent.id}_super_over`,
   teamA: teamBattingFirst,
   teamB: teamBowlingFirst,
   tossWinner: teamBattingFirst,
   tossDecision: 'Batting',
   totalOvers: 1,
   strikerName: config.strikerName || 'Batter 1',
   nonStrikerName: config.nonStrikerName || 'Batter 2',
   bowlerName: config.bowlerName || 'Bowler 1',
   venue: parent.venue,
   groundId: parent.advancedSettings?.groundId || (parent as unknown as { groundId?: string }).groundId,
   advancedSettings: {
    ...parent.advancedSettings,
    // A Super Over is a brand-new match: it must not inherit the parent
    // match's DLS state, or DLS TARGET/PAR appears without any application.
    dlsApplied: false,
    dlsRevisedTarget: undefined,
    dlsRevisedOvers: undefined,
    dlsParScore: undefined,
    isSuperOver: true,
    parentMatchId: parent.id,
    players: Math.min(3, parent.advancedSettings?.players || 11),
    maxOversPerBowler: 1,
   },
  });

  return engine;
 }

 public get currentInnings(): InningsData {
 return this.currentInningsNumber === 2 && this.secondInnings
 ? this.secondInnings
 : this.firstInnings;
 }

 public get maxPlayers(): number {
 return Math.max(2, this.advancedSettings.players || 11);
 }

 public get maxWickets(): number {
  if (this.advancedSettings?.isSuperOver) {
   return 2;
  }
  return this.maxPlayers - 1;
 }

 public get isInningsOver(): boolean {
 const inn = this.currentInnings;
 if (inn.totalWickets >= this.maxWickets) return true;
 if (inn.totalBalls >= this.totalOvers * 6) return true;
 if (this.currentInningsNumber === 2 && inn.totalRuns >= this.targetScore && this.targetScore > 0) {
 return true;
 }
 return false;
 }

 public get isMatchCompleted(): boolean {
 return (
 this.status === 'COMPLETED' ||
 (this.currentInningsNumber === 2 && this.isInningsOver)
);
 }

 /**
  * F9-β3: resolve a person's stable saved-team id from this match's
  * squad for `team`. Returns undefined for guests, free-typed names
  * and legacy squads (empty ids) — playerId is simply not stamped.
  */
 public squadPlayerId(team: string, personName: string): string | undefined {
  const squad =
   team === this.teamA
    ? this.advancedSettings?.teamASquad
    : team === this.teamB
      ? this.advancedSettings?.teamBSquad
      : undefined;
  if (!squad || !personName?.trim()) return undefined;
  const key = playerNameKey(personName);
  const hit = squad.find((p) => p && playerNameKey(p.name) === key);
  return hit?.id ? hit.id : undefined;
 }

 public createEmptyInnings(
 inningsNumber: number,
 battingTeam: string,
 bowlingTeam: string,
 strikerName?: string,
 nonStrikerName?: string,
 bowlerName?: string,
 strikerHand?: BattingHand,
 nonStrikerHand?: BattingHand,
 // Phase 1 (Player ID): stable ids of the SELECTED openers/bowler
 // when the caller knows them (INNINGS_STARTED payload stamps).
 // Present ids win over the squad name lookup, so two same-named
 // squad members no longer share the first one's id; absent ids
 // keep the legacy name-lookup behaviour exactly.
 openerIds?: {
  strikerPlayerId?: string;
  nonStrikerPlayerId?: string;
  bowlerPlayerId?: string;
 }
): InningsData {
 const totalPlayers = this.maxPlayers;
 const players: Player[] = [];

 for (let i = 0; i < totalPlayers; i++) {
 const openerName =
  i === 0 ? strikerName?.trim() || 'Batter 1' : i === 1 ? nonStrikerName?.trim() || 'Batter 2' : '';
 const openerId =
  i === 0
   ? openerIds?.strikerPlayerId || this.squadPlayerId(battingTeam, openerName)
   : i === 1
    ? openerIds?.nonStrikerPlayerId || this.squadPlayerId(battingTeam, openerName)
    : undefined;
 players.push({
 id: `p_${inningsNumber}_${i + 1}`,
 playerId: openerId,
 name: openerName,
 battingHand:
  i === 0 ? strikerHand || 'Right-hand Batsman' : i === 1 ? nonStrikerHand || 'Right-hand Batsman' : 'Right-hand Batsman',
 battingPosition: getBattingPosition(i),
 runs: 0,
 balls: 0,
 fours: 0,
 sixes: 0,
 dotBalls: 0,
 ballLog: [],
 bowlersFaced: {},
 runsVsBowler: {},
 isDismissed: false,
 });
 }

 const bowlers: Bowler[] = [
 {
 id: `b_${inningsNumber}_1`,
 playerId: openerIds?.bowlerPlayerId || this.squadPlayerId(bowlingTeam, bowlerName?.trim() || 'Bowler 1'),
 name: bowlerName?.trim() || 'Bowler 1',
 ballsBowled: 0,
 maidens: 0,
 runs: 0,
 wickets: 0,
 overHistory: [],
 },
 ];

 return {
 inningsNumber,
 team: battingTeam,
 bowlingTeam,
 totalRuns: 0,
 totalWickets: 0,
 totalBalls: 0,
 oversString: '0.0',
 wideRuns: 0,
 nbRuns: 0,
 byeRuns: 0,
 lbRuns: 0,
 penaltyRuns: 0,
 penaltyRunsAgainst: 0,
 players,
 bowlers,
 fallOfWickets: [],
 pastPartnerships: [],
 currentPartnership: {
 batter1: players[0].name,
 batter2: players[1].name,
 ...(players[0].playerId ? { batter1Id: players[0].playerId } : {}),
 ...(players[1].playerId ? { batter2Id: players[1].playerId } : {}),
 runs: 0,
 balls: 0,
 },
 thisOverLog: [],
 thisOverBowlerIdxs: [],
 strikerIdx: 0,
 nonStrikerIdx: 1,
 currentBowlerIdx: 0,
 nextPlayerIdx: 2,
 lastCompletedOverBowlerIdx: -1,
 isOverComplete: false,
 isFreeHit: false,
 };
 }

 /**
  * Phase 1 (Player ID): refresh the current partnership's pair
  * from the crease records — names (as before) plus the stable
  * playerIds when the records carry them, so partnership
  * consumers can key by `batterId ?? name`. Ids are assigned
  * (possibly undefined) rather than deleted so a resumed/rotated
  * pair never keeps a previous occupant's id.
  */
 private syncPartnershipPair(inn: InningsData): void {
 const striker = inn.players[inn.strikerIdx];
 const nonStriker = inn.players[inn.nonStrikerIdx];
 inn.currentPartnership.batter1 = striker.name;
 inn.currentPartnership.batter2 = nonStriker.name;
 inn.currentPartnership.batter1Id = striker.playerId;
 inn.currentPartnership.batter2Id = nonStriker.playerId;
 }

 public saveSnapshot(): void {
 if (this.snapshots.length >= this.maxSnapshots) {
 this.snapshots.shift();
 }
 const stateString = JSON.stringify({
 currentInningsNumber: this.currentInningsNumber,
 targetScore: this.targetScore,
 status: this.status,
 firstInnings: this.firstInnings,
 secondInnings: this.secondInnings,
 // totalOvers + advancedSettings carry DLS state (dlsApplied, revised
 // target/overs). Omitting them made undo restore a hybrid state:
 // pre-DLS targetScore with reduced overs and dlsApplied still true.
 totalOvers: this.totalOvers,
 advancedSettings: this.advancedSettings,
 });
 this.snapshots.push(stateString);
 }

 public undo(): boolean {
 // Bug hunt 5 D5-3: when the last action was a historical ball
 // edit, undo must revert THE EDIT, not delete the newest ball.
 // The edit mutated the ball's payload in place and adopted a
 // replayed snapshot stack, so neither path below can revert it:
 // the snapshot path popped the pre-last-ball snapshot and spliced
 // the last BALL_SCORED, leaving the edit in place and a ball
 // short. editHistoricalBall records the ball's pre-edit payload
 // on the BALL_EDITED event; undoHistoricalEdit restores it and
 // replays. Intercept before both paths (the fallback included —
 // its slice-replay would reproduce the edited payload verbatim).
 const lastActionIdx = this.findLastActionableEventIndex();
 if (
  lastActionIdx !== -1 &&
  this.events[lastActionIdx].type === 'BALL_EDITED'
 ) {
  return this.undoHistoricalEdit(lastActionIdx);
 }

 if (this.snapshots.length > 0) {
  const previous = this.snapshots.pop();
  if (!previous) return false;

  try {
   const data = JSON.parse(previous);
   // A2: capture the LIVE innings before the restore overwrites
   // them — the un-conclude detection below compares against it.
   const liveInningsJson = JSON.stringify([
    this.firstInnings,
    this.secondInnings ?? null,
   ]);
   this.currentInningsNumber = data.currentInningsNumber;
   this.targetScore = data.targetScore;
   this.status = data.status;
   this.firstInnings = data.firstInnings;
   this.secondInnings = data.secondInnings;
   // Older snapshots (pre-fix) may not carry these fields; only restore
   // them when present so legacy snapshot strings keep working.
   if (data.totalOvers !== undefined) this.totalOvers = data.totalOvers;
   if (data.advancedSettings !== undefined) this.advancedSettings = data.advancedSettings;
   this.updatedAt = new Date().toISOString();

   // Prune matching action event so event log stays consistent with scorecard
   const actionIdx = this.findLastActionableEventIndex();
   // Production Readiness 2026-12-16 (A2): undo after completion.
   // MATCH_COMPLETED is not actionable, so it used to survive the
   // undo of the winning ball — the restored state said "in
   // progress" while the log still terminated the match, and any
   // replay resurrected the completed result. When the snapshot
   // being restored predates the terminal event (its status is
   // not terminal), prune the terminal event(s) trailing the
   // undone action with it. The DLS-conclude snapshot is the one
   // case where the restored innings are IDENTICAL to the live
   // ones (conclude changes only status/settings): there undo
   // un-concludes only and the last ball stays scored.
   const trailingTerminalIdx =
    actionIdx !== -1
     ? this.events.findIndex(
        (e, i) => i > actionIdx && e.type === 'MATCH_COMPLETED',
       )
     : -1;
   const restoredInningsJson = JSON.stringify([
    data.firstInnings,
    data.secondInnings ?? null,
   ]);
   if (
    trailingTerminalIdx !== -1 &&
    data.status !== 'COMPLETED' &&
    data.status !== 'ABANDONED' &&
    restoredInningsJson === liveInningsJson
   ) {
    this.events.splice(trailingTerminalIdx, 1);
   } else {
    if (actionIdx !== -1) {
     this.events.splice(actionIdx, 1);
    }
    if (
     trailingTerminalIdx !== -1 &&
     data.status !== 'COMPLETED' &&
     data.status !== 'ABANDONED'
    ) {
     const idx = this.events.findIndex(
      (e, i) => i >= actionIdx && e.type === 'MATCH_COMPLETED',
     );
     if (idx !== -1) this.events.splice(idx, 1);
    }
   }

   this.emitEvent('UNDO_LAST_ACTION', { timestamp: Date.now() });
   return true;
  } catch {
   return false;
  }
 }

 // Fallback when in-memory snapshots is empty (e.g. after browser refresh or IndexedDB reload)
 const actionIdx = this.findLastActionableEventIndex();
 if (actionIdx === -1) {
  return false;
 }

 // A2 (fallback twin): a trailing DLS-conclusion terminal event
 // un-concludes only — replay everything before MATCH_COMPLETED
 // and keep the last ball. A natural completion has no such
 // snapshot-less un-complete (the innings is over; the score page
 // would instantly re-complete it), so undo removes the winning
 // ball and the terminal event with it, exactly as the snapshot
 // path does.
 const trailingTerminal = this.events.findIndex(
  (e, i) => i > actionIdx && e.type === 'MATCH_COMPLETED',
 );
 const eventsToReplay =
  trailingTerminal !== -1 &&
  this.events[trailingTerminal].payload?.dlsApplied
   ? this.events.slice(0, trailingTerminal)
   : this.events.slice(0, actionIdx);
 if (eventsToReplay.length === 0 || !eventsToReplay.some((e) => e.type === 'MATCH_CREATED')) {
  return false;
 }

 try {
  const replayed = EventSourcedMatchEngine.fromEvents(
   EventSourcedMatchEngine.withBackfilledOpenerHands(eventsToReplay, this)
  );
  // Bug hunt 2026-11-26 C-M4: the replay recomputed every ball's
  // derived payload fields authoritatively, but the stored log
  // keeps the pre-edit values on the edited ball (totalRunsGained,
  // isLegalBall, score, over/ball numbers, facer/bowler stamps).
  // Copy the derived fields back per innings/index so the stored
  // log — and everything derived from it, e.g. the live
  // snapshot's over summaries — matches the replayed state.
  // Identity fields (eventId, version, timestamp, ballInput)
  // are never touched.
  const DERIVED_FIELDS = [
   'overNumber', 'ballNumber', 'totalRunsGained', 'isLegalBall',
   'score', 'wickets', 'overs', 'striker', 'bowler', 'dismissedBatter',
   'strikerPlayerId', 'bowlerPlayerId', 'dismissedPlayerId',
  ] as const;
  for (const n of [1, 2] as const) {
   const storedBalls = this.events.filter(
    (e) => e.type === 'BALL_SCORED' && ((e.payload.inningsNumber ?? 1) === n)
   );
   const freshBalls = replayed.events.filter(
    (e) => e.type === 'BALL_SCORED' && ((e.payload.inningsNumber ?? 1) === n)
   );
   if (storedBalls.length !== freshBalls.length) continue;
   storedBalls.forEach((ev, i) => {
    const fp = freshBalls[i].payload as Record<string, unknown>;
    const tp = ev.payload as Record<string, unknown>;
    for (const k of DERIVED_FIELDS) {
     if (fp[k] === undefined) delete tp[k];
     else tp[k] = fp[k];
    }
   });
  }

  this.firstInnings = replayed.firstInnings;
  this.secondInnings = replayed.secondInnings;
  this.currentInningsNumber = replayed.currentInningsNumber;
  this.targetScore = replayed.targetScore;
  this.status = replayed.status;
  this.totalOvers = replayed.totalOvers;
  this.advancedSettings = replayed.advancedSettings;
  this.snapshots = replayed.snapshots;
  this.events = eventsToReplay;
  this.updatedAt = new Date().toISOString();

  this.emitEvent('UNDO_LAST_ACTION', { timestamp: Date.now() });
  return true;
 } catch {
  return false;
 }
 }

 /**
  * Bug hunt 5 D5-3: revert the most recent historical ball edit.
  * The BALL_EDITED event at `editEventIndex` carries the edited
  * ball's pre-edit payload (`previousPayload`, recorded by
  * editHistoricalBall before it mutated the ball). Restore that
  * payload, drop the edit marker, and deterministically replay the
  * whole log — the same authoritative recompute the edit itself
  * used — so the scorecard, the derived payload stamps (C-M4 heal)
  * and the snapshot stack all return to their pre-edit state, and
  * a further undo then undoes the last scored ball as usual.
  * Returns false, changing nothing, when the edit predates the
  * previousPayload record (a legacy log) or the replay diverges.
  */
 private undoHistoricalEdit(editEventIndex: number): boolean {
  const editEvent = this.events[editEventIndex];
  const ep = (editEvent?.payload ?? {}) as {
   inningsNumber?: unknown;
   ballIndex?: unknown;
   previousPayload?: Record<string, unknown>;
  };
  if (
   !ep.previousPayload ||
   (ep.inningsNumber !== 1 && ep.inningsNumber !== 2) ||
   typeof ep.ballIndex !== 'number'
  ) {
   return false;
  }
  const inningsNumber = ep.inningsNumber as number;
  const ballIndex = ep.ballIndex as number;

  const target = this.events.filter(
   (e) => e.type === 'BALL_SCORED' && ((e.payload.inningsNumber ?? 1) === inningsNumber)
  )[ballIndex];
  if (!target) return false;

  // Swap the edited payload for the recorded pre-edit one and drop
  // the marker, keeping both pieces so a failed replay can put the
  // log back exactly as it was.
  const editedPayload = target.payload;
  target.payload = JSON.parse(JSON.stringify(ep.previousPayload));
  this.events.splice(editEventIndex, 1);

  const restoreLog = () => {
   target.payload = editedPayload;
   this.events.splice(editEventIndex, 0, editEvent);
  };

  let replayed: EventSourcedMatchEngine;
  try {
   replayed = EventSourcedMatchEngine.fromEvents(
    EventSourcedMatchEngine.withBackfilledOpenerHands(this.events, this)
   );
  } catch {
   restoreLog();
   return false;
  }

  // Replay-integrity guard (mirrors editHistoricalBall's L6): the
  // pre-edit log was live before the edit, so its replay must
  // reproduce every event; a shortfall means the restore cannot be
  // trusted — refuse it and put the edited log back.
  const countEventsByType = (list: DomainEvent[]): Map<string, number> => {
   const counts = new Map<string, number>();
   for (const e of list) counts.set(e.type, (counts.get(e.type) || 0) + 1);
   return counts;
  };
  const expectedCounts = countEventsByType(this.events);
  expectedCounts.delete('INNINGS_STARTED');
  const replayedCounts = countEventsByType(replayed.events);
  replayedCounts.delete('INNINGS_STARTED');
  let replayDiverged = replayedCounts.size !== expectedCounts.size;
  if (!replayDiverged) {
   for (const [type, count] of expectedCounts) {
    if (replayedCounts.get(type) !== count) {
     replayDiverged = true;
     break;
    }
   }
  }
  if (
   replayDiverged &&
   !EventSourcedMatchEngine.censusOnlyReopenedTerminal(
    expectedCounts,
    replayedCounts,
    replayed,
   )
  ) {
   restoreLog();
   return false;
  }
  if (replayDiverged) {
   // A2: the restored log un-completes the match — prune the
   // stored terminal event so the log matches the open state.
   const tIdx = this.events.findIndex((e) => e.type === 'MATCH_COMPLETED');
   if (tIdx !== -1) this.events.splice(tIdx, 1);
  }

  // C-M4 heal (same as editHistoricalBall): copy the replay's
  // derived payload fields back into the stored log so over
  // summaries and the live snapshot read pre-edit figures again.
  // Identity fields (eventId, version, timestamp, ballInput) are
  // never touched.
  const DERIVED_FIELDS = [
   'overNumber', 'ballNumber', 'totalRunsGained', 'isLegalBall',
   'score', 'wickets', 'overs', 'striker', 'bowler', 'dismissedBatter',
   'strikerPlayerId', 'bowlerPlayerId', 'dismissedPlayerId',
  ] as const;
  for (const n of [1, 2] as const) {
   const storedBalls = this.events.filter(
    (e) => e.type === 'BALL_SCORED' && ((e.payload.inningsNumber ?? 1) === n)
   );
   const freshBalls = replayed.events.filter(
    (e) => e.type === 'BALL_SCORED' && ((e.payload.inningsNumber ?? 1) === n)
   );
   if (storedBalls.length !== freshBalls.length) continue;
   storedBalls.forEach((ev, i) => {
    const fp = freshBalls[i].payload as Record<string, unknown>;
    const tp = ev.payload as Record<string, unknown>;
    for (const k of DERIVED_FIELDS) {
     if (fp[k] === undefined) delete tp[k];
     else tp[k] = fp[k];
    }
   });
  }

  this.firstInnings = replayed.firstInnings;
  this.secondInnings = replayed.secondInnings;
  this.currentInningsNumber = replayed.currentInningsNumber;
  this.targetScore = replayed.targetScore;
  this.status = replayed.status;
  this.totalOvers = replayed.totalOvers;
  this.advancedSettings = replayed.advancedSettings;
  this.snapshots = replayed.snapshots;
  this.updatedAt = new Date().toISOString();

  if (this.isMatchCompleted) {
   const outcome = this.calculateResult();
   this.toScorecard(outcome.winner, outcome.resultText, outcome.loser, outcome.resultType);
  }

  this.emitEvent('UNDO_LAST_ACTION', { timestamp: Date.now() });
  return true;
 }

 public findLastActionableEventIndex(): number {
 for (let i = this.events.length - 1; i >= 0; i--) {
  const t = this.events[i].type;
  // Bug hunt 3 C3-3: INNINGS_STARTED is actionable — startSecondInnings
  // now takes a snapshot, so undo must prune its event too, otherwise
  // the snapshot restore and the log diverge at the innings break.
  // Chase-mode matches are the exception: their INNINGS_STARTED is
  // emitted by createChaseMatch with NO snapshot (it is the match's
  // founding event, not a transition), so it must never be pruned.
  if (t === 'INNINGS_STARTED' && !this.events[i].payload?.isChaseMode) {
   return i;
  }
  if (
   t === 'BALL_SCORED' ||
   t === 'BOWLER_CHANGED' ||
   t === 'STRIKE_SWAPPED' ||
   t === 'BATTER_RETIRED' ||
   t === 'BATTER_RESUMED' ||
   t === 'PENALTY_AWARDED' ||
   // Audit fix L1: these actions now take snapshots (applyDlsTarget,
   // resetDls, renamePlayer), so undo must prune THEIR events too —
   // otherwise the snapshot restore and the log diverge.
   t === 'DLS_TARGET_APPLIED' ||
   t === 'DLS_RESET' ||
   t === 'PLAYER_RENAMED' ||
   // Bug hunt 5 D5-3: a historical edit is actionable — undo()
   // intercepts a trailing BALL_EDITED and reverts the edit
   // itself (undoHistoricalEdit). Listing it here also keeps the
   // snapshot/fallback paths from treating an older ball as the
   // last action when an edit trails it.
   t === 'BALL_EDITED'
  ) {
   return i;
  }
 }
 return -1;
 }

 /**
  * Production Readiness 2026-12-16 (A2): the ONE census
  * difference a historical edit / edit-undo may legitimately
  * produce — the edit un-completes the match (e.g. the winning
  * ball corrected to a dot), so the replayed log has no
  * MATCH_COMPLETED while the stored log still carries one.
  * completeMatch re-derives and refuses to re-emit it. The
  * caller then prunes the stored terminal event so state and
  * log agree the match is open again. Every other shortfall
  * remains a divergence and refuses the edit.
  */
 private static censusOnlyReopenedTerminal(
  expectedCounts: Map<string, number>,
  replayedCounts: Map<string, number>,
  replayed: EventSourcedMatchEngine,
 ): boolean {
  if (replayed.isMatchCompleted || replayed.status === 'COMPLETED') return false;
  if ((expectedCounts.get('MATCH_COMPLETED') ?? 0) !== 1) return false;
  if ((replayedCounts.get('MATCH_COMPLETED') ?? 0) !== 0) return false;
  const types = new Set([...expectedCounts.keys(), ...replayedCounts.keys()]);
  for (const type of types) {
   if (type === 'MATCH_COMPLETED') continue;
   if (expectedCounts.get(type) !== replayedCounts.get(type)) return false;
  }
  return true;
 }

 /**
  * Phase 3.1a: sets the acting signed-in user's uid for
  * actorId stamping (see the actorId field). The score page
  * calls this whenever its auth context resolves or changes;
  * null/undefined clears it (sign-out, anonymous scoring) and
  * events fall back to carrying no actorId, exactly as before
  * this field existed.
  */
 public setActorId(actorId: string | null | undefined): void {
  this.actorId = actorId ? actorId : null;
 }

 public get currentActorId(): string | null {
  return this.actorId;
 }

 private emitEvent(type: DomainEvent['type'], payload: any): DomainEvent {
 // Correctness audit finding 5 (2026-11-11): version and id
 // used to derive from the MUTABLE events.length. undo()
 // splices the last actionable event out, so the next emitted
 // event reused the removed event's version — ambiguous for
 // the version-sorted store reads — and, when the undo and
 // the next ball landed in the same millisecond, its exact
 // eventId: match_events' primary key is eventId, so the
 // bulkPut silently overwrote a stored event. The version now
 // comes from a monotonic counter undo never decrements, and
 // the id gains a random suffix (the sync op id pattern).
 const version = ++this.eventVersionCounter;
 const event: DomainEvent = {
 eventId: `ev_${Date.now()}_${version}_${randomIdToken()}`,
 matchId: this.id,
 version,
 timestamp: Date.now(),
 type,
 // Phase 3.1a: stamp the acting user when one is set; the
 // key is ABSENT otherwise (never undefined), so anonymous
 // event logs stay byte-identical to pre-sharing ones.
 ...(this.actorId ? { actorId: this.actorId } : {}),
 payload,
 };
 this.events.push(event);
 return event;
 }

 public getMaxBowlerLimit(): number {
  return BowlingLimiter.calculateMaxOvers(this.totalOvers, {
   mode: this.advancedSettings.bowlingLimitMode,
   customMaxOvers: this.advancedSettings.maxOversPerBowler ?? this.advancedSettings.manualOverLimit,
   isManualLimitEnabled: this.advancedSettings.bowlingLimitMode === 'custom' || this.advancedSettings.isManualLimitEnabled,
  });
 }

 /**
  * Phase 1 (Player ID): resolve a bowler record index id-first.
  * With a stable id supplied, an exact playerId match wins; a
  * same-named record with NO id yet is the same person (the
  * pre-threading case) and may be claimed; a same-named record
  * carrying a DIFFERENT id is a different person and is never
  * merged into (-1 → caller creates a fresh record). Without an
  * id this is exactly the legacy name lookup.
  */
 private resolveBowlerIndex(inn: InningsData, formatted: string, bowlerPlayerId?: string): number {
  if (bowlerPlayerId) {
   const byId = inn.bowlers.findIndex((b) => !!b.playerId && b.playerId === bowlerPlayerId);
   if (byId !== -1) return byId;
   const byName = inn.bowlers.findIndex(
    (b) => playerNameKey(b.name) === playerNameKey(formatted)
   );
   if (byName !== -1 && !inn.bowlers[byName].playerId) return byName;
   return -1;
  }
  return inn.bowlers.findIndex((b) => playerNameKey(b.name) === playerNameKey(formatted));
 }

 public validateBowlerSelection(
  bowlerName: string,
  bowlerPlayerId?: string
 ): { allowed: boolean; reason?: string } {
  const formatted = bowlerName.trim();
  if (!formatted) {
   return { allowed: false, reason: 'Bowler name cannot be empty.' };
  }
  if (this.isTerminal) {
   return { allowed: false, reason: 'The match is complete.' };
  }
  const inn = this.currentInnings;
  const lastBowler =
   inn.lastCompletedOverBowlerIdx >= 0 && inn.lastCompletedOverBowlerIdx < inn.bowlers.length
    ? inn.bowlers[inn.lastCompletedOverBowlerIdx]
    : undefined;
  const isBackToBack = !!lastBowler && (
   bowlerPlayerId && lastBowler.playerId
    ? lastBowler.playerId === bowlerPlayerId
    : playerNameKey(lastBowler.name) === playerNameKey(formatted)
  );
  const existingIdx = this.resolveBowlerIndex(inn, formatted, bowlerPlayerId);
  const existing = existingIdx !== -1 ? inn.bowlers[existingIdx] : undefined;
  const ballsBowled = existing ? existing.ballsBowled : 0;

  // Quota / finisher back-to-back first, so their established
  // reasons win when several bars apply at once.
  const limiter = BowlingLimiter.validateBowler(
   formatted,
   ballsBowled,
   this.getMaxBowlerLimit(),
   isBackToBack
  );
  if (!limiter.allowed) return limiter;

  // Production Readiness 2026-12-16 (A8): split-over restriction.
  // The back-to-back check above only bars the bowler who
  // FINISHED the previous over. A bowler who bowled part of the
  // previous over (injury change) could bowl the next over, and
  // a replaced bowler could return later in the same over — both
  // illegal (a bowler may not bowl in consecutive overs, and an
  // over is completed by the replacement). Live only: replaying
  // a legacy log recorded under the old rule must reproduce
  // history, not refuse it.
  if (!this.isReplaying && existingIdx !== -1) {
   const stamped = inn.thisOverBowlerIdxs ?? [];
   if (
    existingIdx !== inn.currentBowlerIdx &&
    stamped.includes(existingIdx)
   ) {
    return {
     allowed: false,
     reason: 'This bowler already bowled in this over and cannot return to it.',
    };
   }
   // Previous completed over = the highest over number in any
   // bowler's history. Anyone stamped in it is barred from the
   // current over — except the current bowler mid-over
   // re-selecting himself (a no-op the UI may issue).
   let lastCompletedOver = 0;
   for (const b of inn.bowlers) {
    for (const oh of b.overHistory ?? []) {
     if (oh.overNumber > lastCompletedOver) lastCompletedOver = oh.overNumber;
    }
   }
   if (
    lastCompletedOver > 0 &&
    (existing?.overHistory ?? []).some(
     (oh) => oh.overNumber === lastCompletedOver,
    ) &&
    !(existingIdx === inn.currentBowlerIdx && inn.totalBalls % 6 !== 0)
   ) {
    return {
     allowed: false,
     reason: 'This bowler bowled in the previous over and cannot bowl consecutive overs.',
    };
   }
  }

  return limiter;
 }

 public canBowlerBowl(bowlerName: string): boolean {
  return this.validateBowlerSelection(bowlerName).allowed;
 }

 public changeBowler(
  newBowlerName: string,
  bowlerPlayerId?: string,
  options?: { reason?: 'change' | 'retired-hurt' }
 ): { success: boolean; reason?: string } {
  const formatted = newBowlerName.trim();
  if (!formatted) return { success: false, reason: 'Bowler name cannot be empty.' };
  if (this.isTerminal) return { success: false, reason: 'The match is complete.' };

  const validation = this.validateBowlerSelection(formatted, bowlerPlayerId);
  if (!validation.allowed) {
   return { success: false, reason: validation.reason };
  }

  this.saveSnapshot();
  const inn = this.currentInnings;
  const previousIdx = inn.currentBowlerIdx;
  const previous = inn.bowlers[previousIdx];
  const reason = options?.reason;

  // Phase 1: id-first resolution — a supplied stable id selects
  // THAT bowler's record even when a same-named record exists.
  let existingIdx = this.resolveBowlerIndex(inn, formatted, bowlerPlayerId);

  if (existingIdx !== -1) {
   inn.currentBowlerIdx = existingIdx;
   if (!inn.bowlers[existingIdx].playerId) {
    inn.bowlers[existingIdx].playerId =
     bowlerPlayerId || this.squadPlayerId(inn.bowlingTeam, formatted);
   }
  } else {
   inn.bowlers.push({
    id: `b_${inn.inningsNumber}_${inn.bowlers.length + 1}`,
    playerId: bowlerPlayerId || this.squadPlayerId(inn.bowlingTeam, formatted),
    name: formatted,
    ballsBowled: 0,
    maidens: 0,
    runs: 0,
    wickets: 0,
    overHistory: [],
   });
   existingIdx = inn.bowlers.length - 1;
   inn.currentBowlerIdx = existingIdx;
  }

  // Long-press menu (2026-12-21): retired hurt flags the outgoing
  // bowler; a clean change before any delivery removes a pristine
  // wrongly-selected record so it never pollutes the bowling card.
  if (previous && previousIdx !== existingIdx) {
   if (reason === 'retired-hurt') {
    previous.retiredHurt = true;
   } else if (
    reason === 'change' &&
    inn.thisOverLog.length === 0 &&
    previous.ballsBowled === 0 &&
    previous.runs === 0 &&
    previous.wickets === 0 &&
    (previous.overHistory ?? []).length === 0 &&
    !(inn.thisOverBowlerIdxs ?? []).includes(previousIdx) &&
    inn.lastCompletedOverBowlerIdx !== previousIdx
   ) {
    inn.bowlers.splice(previousIdx, 1);
    if (inn.currentBowlerIdx > previousIdx) inn.currentBowlerIdx -= 1;
    if (inn.lastCompletedOverBowlerIdx > previousIdx) inn.lastCompletedOverBowlerIdx -= 1;
    inn.thisOverBowlerIdxs = (inn.thisOverBowlerIdxs ?? []).map((i) =>
     i > previousIdx ? i - 1 : i
    );
   }
  }
  // Returning to bowl clears the hurt flag (UI reminded first).
  if (inn.bowlers[inn.currentBowlerIdx]) {
   delete inn.bowlers[inn.currentBowlerIdx].retiredHurt;
  }

  // Only reset the over log at an over boundary. Clearing it mid-over
  // (e.g. an injury change) corrupted three things at once: the recent-balls
  // display, the maiden calculation (which reads the completed log), and
  // the historical-ball edit index mapping. Extras-only start
  // (totalBalls 0, log non-empty) is mid-over, not a boundary.
  if (inn.isOverComplete || (inn.totalBalls % 6 === 0 && inn.thisOverLog.length === 0)) {
   inn.thisOverLog = [];
   inn.thisOverBowlerIdxs = [];
  }
  inn.isOverComplete = false;
  this.updatedAt = new Date().toISOString();

  this.emitEvent('BOWLER_CHANGED', {
   bowlerName: formatted,
   ...(bowlerPlayerId ? { bowlerPlayerId } : {}),
   ...(reason ? { reason } : {}),
   ...(reason === 'retired-hurt' && previous
    ? { previousBowlerName: previous.name }
    : {}),
  });
  return { success: true };
 }

 /**
  * Renames a batsman or bowler by ID or current name while preserving all statistics,
  * ID, ball records, and match state.
  */
 public renamePlayer(
  playerIdOrName: string,
  newName: string
 ): { success: boolean; error?: string; oldName?: string; newName?: string } {
  const trimmed = cleanPlayerName(newName).trim().replace(/\s+/g, ' ');
  if (!trimmed) {
   return { success: false, error: 'Player name cannot be empty.' };
  }
  if (trimmed.length > 50) {
   return { success: false, error: 'Player name cannot exceed 50 characters.' };
  }
  if (!/[a-zA-Z0-9\u0980-\u09FF]/.test(trimmed)) {
   return { success: false, error: 'Player name must contain valid letters or numbers.' };
  }

  const searchKey = playerIdOrName.trim();
  let found = false;
  let oldName = '';

  const inningsList = [this.firstInnings, this.secondInnings].filter(Boolean) as InningsData[];

  // Audit fix L1: snapshot before mutating so undo() restores the
  // pre-rename state and prunes PLAYER_RENAMED (see applyDlsTarget).
  // Existence is pre-scanned with the same match predicates the
  // mutation loop below uses, so a failed rename takes no snapshot.
  const exists = inningsList.some(
   (inn) =>
    inn.players.some(
     (p) =>
      p.id === searchKey ||
      playerNameKey(p.name) === playerNameKey(searchKey)
    ) ||
    inn.bowlers.some(
     (b) =>
      b.id === searchKey ||
      playerNameKey(b.name) === playerNameKey(searchKey)
    )
  );
  if (!exists) {
   return { success: false, error: `Player with identifier "${playerIdOrName}" was not found.` };
  }
  this.saveSnapshot();

  for (const inn of inningsList) {
   // 1. Check players (batters)
   const batter = inn.players.find(
    (p) =>
     p.id === searchKey ||
     playerNameKey(p.name) === playerNameKey(searchKey)
   );

   if (batter) {
    found = true;
    oldName = cleanPlayerName(batter.name);
    batter.name = batter.isDismissed && batter.dismissalText
     ? `${trimmed} (${batter.dismissalText})`
     : trimmed;

    // Update current partnership
    if (playerNameKey(inn.currentPartnership.batter1) === playerNameKey(oldName)) {
     inn.currentPartnership.batter1 = trimmed;
    }
    if (playerNameKey(inn.currentPartnership.batter2) === playerNameKey(oldName)) {
     inn.currentPartnership.batter2 = trimmed;
    }

    // Update past partnerships
    for (const p of inn.pastPartnerships) {
     if (playerNameKey(p.batter1) === playerNameKey(oldName)) {
      p.batter1 = trimmed;
     }
     if (playerNameKey(p.batter2) === playerNameKey(oldName)) {
      p.batter2 = trimmed;
     }
    }

    // Update fall of wickets
    for (const f of inn.fallOfWickets) {
     if (playerNameKey(f.player) === playerNameKey(oldName)) {
      f.player = trimmed;
     }
    }
   }

   // 2. Check bowlers
   const bowler = inn.bowlers.find(
    (b) =>
     b.id === searchKey ||
     playerNameKey(b.name) === playerNameKey(searchKey)
   );

   if (bowler) {
    found = true;
    oldName = cleanPlayerName(bowler.name);
    bowler.name = trimmed;

    // Update fall of wickets where this bowler took the wicket
    for (const f of inn.fallOfWickets) {
     if (f.bowler && playerNameKey(f.bowler) === playerNameKey(oldName)) {
      f.bowler = trimmed;
     }
     if (f.dismissal && f.dismissal.includes(oldName)) {
      f.dismissal = f.dismissal.replaceAll(oldName, trimmed);
     }
    }

    // Update batter head-to-head records. Only NAME-keyed entries move:
    // L3 id-keyed entries (pl_…) follow the person across this rename
    // by design and must not be re-keyed.
    for (const p of inn.players) {
     if (p.bowler && playerNameKey(p.bowler) === playerNameKey(oldName)) {
      p.bowler = trimmed;
     }
     if (p.bowlersFaced && p.bowlersFaced[oldName] !== undefined) {
      p.bowlersFaced[trimmed] = (p.bowlersFaced[trimmed] || 0) + p.bowlersFaced[oldName];
      delete p.bowlersFaced[oldName];
     }
     if (p.runsVsBowler && p.runsVsBowler[oldName] !== undefined) {
      p.runsVsBowler[trimmed] = (p.runsVsBowler[trimmed] || 0) + p.runsVsBowler[oldName];
      delete p.runsVsBowler[oldName];
     }
    }
   }
  }

  if (!found) {
   return { success: false, error: `Player with identifier "${playerIdOrName}" was not found.` };
  }

  // Update historic events payloads to maintain consistency
  for (const ev of this.events) {
   if (ev.payload?.bowler && playerNameKey(ev.payload.bowler) === playerNameKey(oldName)) {
    ev.payload.bowler = trimmed;
   }
   if (ev.payload?.batsman && playerNameKey(ev.payload.batsman) === playerNameKey(oldName)) {
    ev.payload.batsman = trimmed;
   }
   if (ev.payload?.striker && playerNameKey(ev.payload.striker) === playerNameKey(oldName)) {
    ev.payload.striker = trimmed;
   }
   if (ev.payload?.nonStriker && playerNameKey(ev.payload.nonStriker) === playerNameKey(oldName)) {
    ev.payload.nonStriker = trimmed;
   }
   if (ev.payload?.strikerName && playerNameKey(ev.payload.strikerName) === playerNameKey(oldName)) {
    ev.payload.strikerName = trimmed;
   }
   if (ev.payload?.nonStrikerName && playerNameKey(ev.payload.nonStrikerName) === playerNameKey(oldName)) {
    ev.payload.nonStrikerName = trimmed;
   }
   if (ev.payload?.bowlerName && playerNameKey(ev.payload.bowlerName) === playerNameKey(oldName)) {
    ev.payload.bowlerName = trimmed;
   }
   if (ev.payload?.ballInput) {
    if (ev.payload.ballInput.fielderName && playerNameKey(ev.payload.ballInput.fielderName) === playerNameKey(oldName)) {
     ev.payload.ballInput.fielderName = trimmed;
    }
    if (ev.payload.ballInput.newBatsmanName && playerNameKey(ev.payload.ballInput.newBatsmanName) === playerNameKey(oldName)) {
     ev.payload.ballInput.newBatsmanName = trimmed;
    }
   }
  }

  this.updatedAt = new Date().toISOString();
  this.emitEvent('PLAYER_RENAMED', {
   playerId: searchKey,
   oldName,
   newName: trimmed,
  });

  return { success: true, oldName, newName: trimmed };
 }

 public swapStrike(saveHistory = true): void {
 if (this.isTerminal) return;
 if (saveHistory) this.saveSnapshot();
 this.swapStrikeInternal();
 this.updatedAt = new Date().toISOString();
 this.emitEvent('STRIKE_SWAPPED', {});
 }

 private swapStrikeInternal(): void {
 const inn = this.currentInnings;
 const temp = inn.strikerIdx;
 inn.strikerIdx = inn.nonStrikerIdx;
 inn.nonStrikerIdx = temp;
 }

 /**
  * Bug hunt 2026-11-26 C-M6: the state changes of a Retired Hurt
  * retirement, mirroring retirePlayer's 'Retire Hurt' path (fall of
  * wickets entry WITHOUT a wicket, batter marked not-out and
  * resumable, replacement brought in) but without an event or a
  * snapshot — scoreBall already snapshotted, and the conversion is
  * reproduced on replay from ballInput.isRetiredHurt.
  */
 private applyRetiredHurt(targetIdx: number): void {
 const inn = this.currentInnings;
 const retiredPlayer = inn.players[targetIdx];
 if (!retiredPlayer) return;
 const isStriker = targetIdx === inn.strikerIdx;

 inn.fallOfWickets.push({
 score: inn.totalRuns,
 wicket: inn.totalWickets,
 over: oversString(inn.totalBalls),
 player: retiredPlayer.name,
 playerId: retiredPlayer.id,
 dismissalType: 'Retire Hurt',
 dismissal: `${retiredPlayer.name} (Retire Hurt)`,
 });

 inn.pastPartnerships.push({
 batter1: inn.players[inn.strikerIdx].name,
 batter2: inn.players[inn.nonStrikerIdx].name,
 ...(inn.players[inn.strikerIdx].playerId
  ? { batter1Id: inn.players[inn.strikerIdx].playerId }
  : {}),
 ...(inn.players[inn.nonStrikerIdx].playerId
  ? { batter2Id: inn.players[inn.nonStrikerIdx].playerId }
  : {}),
 runs: inn.currentPartnership.runs,
 balls: inn.currentPartnership.balls,
 });

 retiredPlayer.isDismissed = false;
 retiredPlayer.dismissalText = '(Retire Hurt)';
 retiredPlayer.dismissalType = 'Retire Hurt';
 retiredPlayer.name = `${retiredPlayer.name} (Retire Hurt)`;

 inn.currentPartnership = {
 batter1: '',
 batter2: '',
 runs: 0,
 balls: 0,
 };

 if (inn.nextPlayerIdx < inn.players.length) {
  if (!inn.players[inn.nextPlayerIdx].name || !inn.players[inn.nextPlayerIdx].name.trim()) {
   inn.players[inn.nextPlayerIdx] = {
    ...inn.players[inn.nextPlayerIdx],
    name: `Batter ${inn.nextPlayerIdx + 1}`,
   };
  }
  if (isStriker) {
  inn.strikerIdx = inn.nextPlayerIdx;
  } else {
  inn.nonStrikerIdx = inn.nextPlayerIdx;
  }
  inn.nextPlayerIdx++;
 }

 this.syncPartnershipPair(inn);

 this.updatedAt = new Date().toISOString();
 }

 public retirePlayer(isStriker: boolean, type: 'Retire Out' | 'Retire Hurt'): boolean {
 if (this.isTerminal) return false;
 const inn = this.currentInnings;
 const isRetireOut = type === 'Retire Out';
 if (inn.totalWickets >= this.maxWickets) return false;
 if (!isRetireOut && inn.nextPlayerIdx >= inn.players.length) return false;

 this.saveSnapshot();
 const targetIdx = isStriker ? inn.strikerIdx : inn.nonStrikerIdx;
 const retiredPlayer = inn.players[targetIdx];

 inn.fallOfWickets.push({
 score: inn.totalRuns,
 wicket: isRetireOut ? inn.totalWickets + 1 : inn.totalWickets,
 over: oversString(inn.totalBalls),
 player: retiredPlayer.name,
 playerId: retiredPlayer.id,
 dismissalType: type,
 dismissal: `${retiredPlayer.name} (${type})`,
 });

 inn.pastPartnerships.push({
 batter1: inn.players[inn.strikerIdx].name,
 batter2: inn.players[inn.nonStrikerIdx].name,
 ...(inn.players[inn.strikerIdx].playerId
  ? { batter1Id: inn.players[inn.strikerIdx].playerId }
  : {}),
 ...(inn.players[inn.nonStrikerIdx].playerId
  ? { batter2Id: inn.players[inn.nonStrikerIdx].playerId }
  : {}),
 runs: inn.currentPartnership.runs,
 balls: inn.currentPartnership.balls,
 });

 // Retired Hurt is NOT a dismissal under the Laws (the batter may
 // resume later); only Retired Out counts as out. Recording hurt as
 // dismissed corrupted batting averages, did-not-bat lists and the
 // player's status on every card (Ultimate audit F1).
 retiredPlayer.isDismissed = isRetireOut;
 retiredPlayer.dismissalText = `(${type})`;
 retiredPlayer.dismissalType = type;
 retiredPlayer.name = `${retiredPlayer.name} (${type})`;

 inn.currentPartnership = {
 batter1: '',
 batter2: '',
 runs: 0,
 balls: 0,
 };

 if (isRetireOut) inn.totalWickets++;

 if (inn.nextPlayerIdx < inn.players.length) {
  if (!inn.players[inn.nextPlayerIdx].name || !inn.players[inn.nextPlayerIdx].name.trim()) {
   inn.players[inn.nextPlayerIdx] = {
    ...inn.players[inn.nextPlayerIdx],
    name: `Batter ${inn.nextPlayerIdx + 1}`,
   };
  }
  if (isStriker) {
  inn.strikerIdx = inn.nextPlayerIdx;
  } else {
  inn.nonStrikerIdx = inn.nextPlayerIdx;
  }
  inn.nextPlayerIdx++;
 }

 this.syncPartnershipPair(inn);

 this.updatedAt = new Date().toISOString();
 this.emitEvent('BATTER_RETIRED', { player: retiredPlayer.name, type, isStriker });
 return true;
 }

 /**
  * L4: finds a retired-hurt batter in this innings by positional id
  * or cleaned name (the stored name carries the "(Retire Hurt)"
  * suffix). Players at the crease are never candidates.
  */
 private findRetiredHurtIndex(inn: InningsData, nameOrId: string): number {
 const clean = playerNameKey(nameOrId);
 return inn.players.findIndex(
  (p, i) =>
  i !== inn.strikerIdx &&
  i !== inn.nonStrikerIdx &&
  isRetiredHurt(p) &&
  (p.id === nameOrId || playerNameKey(p.name) === clean)
 );
 }

 /** Restores a retired-hurt record to an in-progress batter. */
 private applyResumption(inn: InningsData, idx: number): void {
 const p = inn.players[idx];
 p.name = cleanPlayerName(p.name);
 p.dismissalType = undefined;
 p.dismissalText = undefined;
 }

 /**
  * L4: can a retired-hurt batter resume at this crease end right
  * now? Only when the slot's occupant is the fresh placeholder the
  * engine placed for the wicket (or retirement) that has just
  * fallen — the post-wicket batter-selector situation.
  */
 public canResumeRetiredBatter(isStriker: boolean): boolean {
 const inn = this.currentInnings;
 const creaseIdx = isStriker ? inn.strikerIdx : inn.nonStrikerIdx;
 const occupant = inn.players[creaseIdx];
 return (
  creaseIdx === inn.nextPlayerIdx - 1 &&
  !!occupant &&
  !occupant.isDismissed &&
  !occupant.dismissalType &&
  (occupant.balls ?? 0) === 0 &&
  (occupant.runs ?? 0) === 0
 );
 }

 /**
  * L4: resumes a retired-hurt batter at a crease slot (the selector
  * flow: the wicket ball was already scored with a placeholder).
  * The resumed record keeps its original slot, runs and balls; the
  * placeholder slot becomes the next unused slot again, so no record
  * is created, moved or renamed. Refuses when the slot's occupant
  * has already batted.
  */
 public resumeRetiredBatter(
 nameOrId: string,
 isStriker: boolean
 ): { success: boolean; error?: string } {
 if (this.isTerminal) {
  return { success: false, error: 'The match is complete.' };
 }
 const inn = this.currentInnings;
 const resumeIdx = this.findRetiredHurtIndex(inn, nameOrId);
 if (resumeIdx < 0) {
  return { success: false, error: 'No retired-hurt batter found by that name.' };
 }
 if (!this.canResumeRetiredBatter(isStriker)) {
  return {
   success: false,
   error: 'A retired-hurt batter can resume only when a wicket has just fallen.',
  };
 }

 this.saveSnapshot();
 const creaseIdx = isStriker ? inn.strikerIdx : inn.nonStrikerIdx;
 inn.nextPlayerIdx = creaseIdx;
 this.applyResumption(inn, resumeIdx);
 if (isStriker) {
  inn.strikerIdx = resumeIdx;
 } else {
  inn.nonStrikerIdx = resumeIdx;
 }
 this.syncPartnershipPair(inn);
 this.updatedAt = new Date().toISOString();
 this.emitEvent('BATTER_RESUMED', {
  player: inn.players[resumeIdx].name,
  playerId: inn.players[resumeIdx].id,
  isStriker,
 });
 return { success: true };
 }

 public awardPenaltyRuns(runs: number, awardedToBattingTeam: boolean, reason: string): void {
 if (this.isTerminal || this.isInningsOver) return;
 this.saveSnapshot();
 const inn = this.currentInnings;

 const entry = awardedToBattingTeam ? `+${runs}P` : `-${runs}P`;
 if (awardedToBattingTeam) {
 inn.totalRuns += runs;
 inn.penaltyRuns += runs;
 inn.currentPartnership.runs += runs;
 } else {
 // Bug hunt C-2: penalty runs awarded AGAINST the batting side
 // are runs for the OTHER team (they are credited to the
 // opposing side's total). penaltyRunsAgainst stays as the
 // audit record on this innings; the credit itself must land
 // in a total — previously it reached nothing at all.
 inn.penaltyRunsAgainst += runs;
 if (this.currentInningsNumber === 2) {
  // The opposing side's innings already exists (it batted
  // first): credit it retroactively, as real scorecards record
  // it, and lift the target by the same amount — targetScore
  // was fixed at the innings break and calculateResult prefers
  // it over firstInnings.totalRuns + 1.
  this.firstInnings.totalRuns += runs;
  this.firstInnings.penaltyRuns += runs;
  if (this.targetScore > 0) {
   this.targetScore += runs;
  }
 }
 // In innings 1 the opposing innings does not exist yet:
 // startSecondInnings credits the new innings from
 // firstInnings.penaltyRunsAgainst when it is created. That
 // field is scorecard-persisted and snapshot-restored, so the
 // deferred credit survives save/resume and event replay
 // (PENALTY_AWARDED precedes INNINGS_STARTED in the log).
 }

 this.appendThisOverLog(inn, entry);
 this.updatedAt = new Date().toISOString();
 this.emitEvent('PENALTY_AWARDED', { runs, awardedToBattingTeam, reason });
 }

 /**
 * Main Scoring Function — Executes ball delivery rules with total fidelity
 */
 public scoreBall(input: BallInput): 'bowler-limit' | undefined {
  if (this.isTerminal || this.isInningsOver || this.currentInnings.isOverComplete) return undefined;

  const currentInn = this.currentInnings;
  if (currentInn.currentBowlerIdx >= 0 && currentInn.currentBowlerIdx < currentInn.bowlers.length) {
   const currentBowler = currentInn.bowlers[currentInn.currentBowlerIdx];
   if (Math.floor(currentBowler.ballsBowled / 6) >= this.getMaxBowlerLimit()) {
    // Bug hunt C-5: this used to be a silent return. After a
    // mid-innings DLS overs reduction the per-bowler limit can
    // drop onto the bowler mid-spell, and every keypad tap then
    // did nothing with no explanation — the scorer sees a frozen
    // app. Signal the caller so the UI can say why and ask for
    // a bowler change. (Callers that ignore the result behave
    // exactly as before.)
    return 'bowler-limit';
   }
  }

  this.saveSnapshot();
  const inn = this.currentInnings;

  // Bug hunt 2026-11-26 C-H1: capture the FACING batter before any
  // mutation. The BALL_SCORED payload used to stamp the post-ball
  // striker, so the live feed credited odd runs to the partner and
  // wickets to the incoming batter.
  const facerName = inn.players[inn.strikerIdx]?.name;
  // Phase 1 (Player ID): the same pre-mutation capture for the
  // stable identities — the BALL_SCORED payload stamps these so
  // payload-reading aggregators can key by id instead of name.
  const facerPlayerId = inn.players[inn.strikerIdx]?.playerId;
  const bowlerPlayerId = inn.bowlers[inn.currentBowlerIdx]?.playerId;

 let {
 runsScored,
 isWide = false,
 isNoBall = false,
 isByes = false,
 isLegByes = false,
 isWicket = false,
 dismissalType,
 fielderName,
 newBatsmanName,
 newBatsmanId,
 newBatsmanHand,
 isStrikerOut = true,
 } = input;

 // Wagon Wheel Phase 4: an optional shot zone rides the ball like
 // any other input field. Out-of-range values are dropped here at
 // the boundary (never thrown on), so a bad caller or a hand-edited
 // backup cannot poison the log.
 const shotZone = normalizeShotZone(input.shotZone);

 // Production Readiness 2026-12-16 (A5): runs are a finite
 // non-negative integer, and on a legal delivery a dismissal
 // that cannot carry completed runs (Bowled, Caught, LBW,
 // Stumped, Hit Wicket, Hit the Ball Twice, Timed Out) zeroes
 // them defensively — the OutModal gate is the first line, this
 // is the engine's. Extras deliveries keep their runs (wide +
 // stumped additional runs are real), as do Run Out /
 // Obstructing / retirements.
 if (!Number.isFinite(runsScored) || runsScored < 0) runsScored = 0;
 runsScored = Math.floor(runsScored);
 if (
  isWicket &&
  !isWide &&
  !isNoBall &&
  !isByes &&
  !isLegByes &&
  dismissalType &&
  !dismissalAllowsCompletedRuns(dismissalType)
 ) {
  runsScored = 0;
 }

 // Normalization: Under MCC Laws 21 & 22, No-Ball supersedes Wide.
 // A delivery cannot be both Wide and No-Ball, preventing duplicate penalties.
 if (isNoBall) {
  isWide = false;
 }
 if (isWide) {
  isByes = false;
  isLegByes = false;
 }

 // Bug Hunt 6 BH6-52: the 'Retired Hurt' conversion (C-M6, below)
 // must run BEFORE the three delivery-type dismissal strips. A
 // retirement is not a dismissal the Laws protect against on a
 // free hit / no-ball / wide — the batter leaves voluntarily or
 // hurt — but the strips cleared isWicket for 'Retired Hurt'
 // first, after which the conversion's (isWicket ||
 // input.isRetiredHurt) condition could no longer fire and the
 // retirement was silently dropped: the ball scored as a plain
 // delivery and the hurt batter stayed at the crease. Converting
 // first sets isWicket = false itself, so the strips below stay
 // no-ops for retirements exactly as C-M6 intended.
 let retireHurtTargetIdx = -1;
 if (dismissalType === 'Retired Hurt' && (isWicket || input.isRetiredHurt)) {
  retireHurtTargetIdx = isStrikerOut ? inn.strikerIdx : inn.nonStrikerIdx;
  isWicket = false;
 }

 // Free Hit dismissal restriction: On a Free Hit, batters can ONLY be out by Run Out, Obstructing Field, or Hit Ball Twice
 if (inn.isFreeHit && isWicket && !isAllowedOnFreeHit(dismissalType)) {
  isWicket = false;
 }

 // No-Ball dismissal restriction: Under MCC Law 21.18, batters can ONLY be out Run Out, Obstructing Field, or Hit Ball Twice
 if (isNoBall && isWicket && !isAllowedOnNoBall(dismissalType)) {
  isWicket = false;
 }

 // Wide dismissal restriction: Under MCC Law 22.17, batters cannot be out Bowled, Caught, LBW, or Hit Ball Twice
 if (isWide && isWicket && !isAllowedOnWide(dismissalType)) {
  isWicket = false;
 }

 // Bug hunt 2026-11-26 C-M6: 'Retired Hurt' is NOT a dismissal
 // (Laws; Ultimate F1), but the wicket modal lists it among the
 // dismissal types, so callers can route it here as a wicket.
 // Convert it: the delivery is scored as a normal ball, then the
 // batter is retired via applyRetiredHurt (resumable, not out).
 // ballInput carries isRetiredHurt so replay reproduces this.
 // (The conversion itself now sits ABOVE the delivery-type
 // dismissal strips — see the BH6-52 note there.)

 let penalty = 0;
 let needsReball = false;

 if (isWide && this.advancedSettings.wideBall) {
 penalty += this.advancedSettings.wideRun || 1;
 if (this.advancedSettings.wideReball) needsReball = true;
 }

 if (isNoBall && this.advancedSettings.noBall) {
 penalty += this.advancedSettings.noBallRun || 1;
 if (this.advancedSettings.noBallReball) needsReball = true;
 }

 const totalRunsGained = runsScored + penalty;
 inn.totalRuns += totalRunsGained;
 inn.currentPartnership.runs += totalRunsGained;

 if (isWide) inn.wideRuns += totalRunsGained;
 if (isNoBall) inn.nbRuns += penalty;
 if (isByes) inn.byeRuns += runsScored;
 if (isLegByes) inn.lbRuns += runsScored;

 const isLegalBall = !needsReball;

 // Update Free Hit state:
 // No ball triggers Free Hit on next ball. Legal ball consumes it. Wide or subsequent No ball preserves it.
 // Audit fix L3: a wide NEVER consumes the free hit under ICC playing
 // conditions — even when the non-standard wideReball:false setting
 // makes the wide count as a bowled ball for over purposes, the free
 // hit carries to the next delivery.
 if (isNoBall && this.advancedSettings.noBall) {
 inn.isFreeHit = true;
 } else if (isLegalBall && !isWide && !isNoBall && inn.isFreeHit) {
 inn.isFreeHit = false;
 }

 // Ensure immutable references for current bowler and striker
 inn.players = inn.players.map((p, idx) =>
  idx === inn.strikerIdx
   ? {
      ...p,
      ballLog: [...(p.ballLog || [])],
      bowlersFaced: { ...(p.bowlersFaced || {}) },
      runsVsBowler: { ...(p.runsVsBowler || {}) },
     }
   : p
 );

 inn.bowlers = inn.bowlers.map((b, idx) =>
  idx === inn.currentBowlerIdx
   ? {
      ...b,
      overHistory: b.overHistory
       ? b.overHistory.map((oh) => ({ ...oh, log: [...oh.log] }))
       : [],
     }
   : b
 );

 inn.thisOverLog = [...inn.thisOverLog];
 inn.thisOverBowlerIdxs = inn.thisOverBowlerIdxs ? [...inn.thisOverBowlerIdxs] : [];
 inn.currentPartnership = { ...inn.currentPartnership };

 if (isLegalBall) {
 inn.totalBalls++;
 inn.currentPartnership.balls++;
 inn.bowlers[inn.currentBowlerIdx].ballsBowled++;
 }

 // Bowler charged runs: Byes and Leg-Byes are NOT charged to the bowler,
 // but any No-Ball penalty (or Wide penalty) IS charged to the bowler.
 if (isByes || isLegByes) {
  inn.bowlers[inn.currentBowlerIdx].runs += penalty;
 } else {
  inn.bowlers[inn.currentBowlerIdx].runs += totalRunsGained;
 }

 // Striker runs
 if (!isWide && !isByes && !isLegByes) {
 inn.players[inn.strikerIdx].runs += runsScored;
 if (runsScored === 4) inn.players[inn.strikerIdx].fours++;
 if (runsScored === 6) inn.players[inn.strikerIdx].sixes++;
 }

 // Striker balls faced (wide does not count as ball faced)
 if (isLegalBall || isNoBall) {
 if (!isWide) inn.players[inn.strikerIdx].balls++;
 }

 // Striker dot balls
 if (isLegalBall && !isWide && !isByes && !isLegByes && runsScored === 0) {
 inn.players[inn.strikerIdx].dotBalls++;
 }

 // Striker personal ball log
 if (!isWide) {
 let ballEntry: string;
 // Bug Hunt 6 BH6-51: 'W' is the STRIKER's entry only when the
 // striker is the man out. On a non-striker run out the striker
 // survived the ball — his log must show his own outcome (the
 // completed runs / extra), exactly as the non-wicket branch
 // below encodes it; stamping 'W' marked him dismissed in his
 // personal record (and in every dot-ball / wagon derivation
 // that reads ballLog) while the card said not out.
 if (isWicket && isStrikerOut) {
 ballEntry = 'W';
 } else if (isNoBall) {
 ballEntry = `Nb${runsScored > 0 ? runsScored : ''}`;
 } else if (isByes) {
 ballEntry = `B${runsScored > 0 ? runsScored : ''}`;
 } else if (isLegByes) {
 ballEntry = `LB${runsScored > 0 ? runsScored : ''}`;
 } else {
 ballEntry = runsScored.toString();
 }

 inn.players[inn.strikerIdx].ballLog.push(ballEntry);

 // L3: matchup maps are keyed by the bowler's stable playerId when
 // the bowler carries one, falling back to the name (guests, legacy).
 // Readers (bowlerMatchup.ts) understand both key shapes.
 const matchupKey = bowlerMatchupKey(inn.bowlers[inn.currentBowlerIdx]);
 inn.players[inn.strikerIdx].bowlersFaced[matchupKey] =
 (inn.players[inn.strikerIdx].bowlersFaced[matchupKey] || 0) + 1;

 if (!isByes && !isLegByes) {
 inn.players[inn.strikerIdx].runsVsBowler[matchupKey] =
 (inn.players[inn.strikerIdx].runsVsBowler[matchupKey] || 0) + runsScored;
 }
 }

 // ── WICKET HANDLING ──
 let dismissedBatterName: string | undefined;
 let dismissedPlayerId: string | undefined;
 if (isWicket) {
 const outIdx = isStrikerOut ? inn.strikerIdx : inn.nonStrikerIdx;
 inn.players[outIdx] = { ...inn.players[outIdx] };
 const dismissedPlayer = inn.players[outIdx];
 dismissedBatterName = dismissedPlayer.name;
 dismissedPlayerId = dismissedPlayer.playerId;
 const fielder = fielderName?.trim();

 let dismissalText = dismissalType || '';
 if (fielder) {
 if (dismissalType === 'Caught') dismissalText = `Caught by ${fielder}`;
 else if (dismissalType === 'Run Out') dismissalText = `Run Out by ${fielder}`;
 else if (dismissalType === 'Stumped') dismissalText = `Stumped by ${fielder}`;
 else dismissalText = `${dismissalType} (${fielder})`;
 }

  const isCreditToBowler = !dismissalType || isBowlerCredited(dismissalType);
 inn.fallOfWickets.push({
 score: inn.totalRuns,
 wicket: inn.totalWickets + 1,
 over: oversString(inn.totalBalls),
 player: dismissedPlayer.name,
 playerId: dismissedPlayer.id,
 dismissalType,
 dismissal: dismissalText,
 fielder: fielder || undefined,
 bowler: isCreditToBowler ? inn.bowlers[inn.currentBowlerIdx]?.name : undefined,
 bowlerId: isCreditToBowler ? inn.bowlers[inn.currentBowlerIdx]?.id : undefined,
 });

 inn.pastPartnerships.push({
 batter1: inn.players[inn.strikerIdx].name,
 batter2: inn.players[inn.nonStrikerIdx].name,
 ...(inn.players[inn.strikerIdx].playerId
  ? { batter1Id: inn.players[inn.strikerIdx].playerId }
  : {}),
 ...(inn.players[inn.nonStrikerIdx].playerId
  ? { batter2Id: inn.players[inn.nonStrikerIdx].playerId }
  : {}),
 runs: inn.currentPartnership.runs,
 balls: inn.currentPartnership.balls,
 });

  inn.totalWickets++;
  if (isWide) {
   this.appendThisOverLog(inn, runsScored > 0 ? `Wd+${runsScored}+W` : 'Wd+W');
  } else if (isNoBall) {
   this.appendThisOverLog(inn, runsScored > 0 ? `Nb+${runsScored}+W` : 'Nb+W');
  } else if (isByes) {
   this.appendThisOverLog(inn, runsScored > 0 ? `B+${runsScored}+W` : 'B+W');
  } else if (isLegByes) {
   this.appendThisOverLog(inn, runsScored > 0 ? `LB+${runsScored}+W` : 'LB+W');
  } else {
   // Encode completed runs (e.g. a run out after 2 runs) so the maiden
   // check can see them; a bare 'W' made those runs vanish from the log.
   this.appendThisOverLog(inn, runsScored > 0 ? `${runsScored}+W` : 'W');
  }

 // Bowler credit: Bowled, Caught, LBW, Stumped, Hit Wicket
 if (!dismissalType || isBowlerCredited(dismissalType)) {
 inn.bowlers[inn.currentBowlerIdx].wickets++;
 }

 dismissedPlayer.isDismissed = true;
 dismissedPlayer.dismissalText = dismissalText;
 dismissedPlayer.dismissalType = dismissalType;
 dismissedPlayer.fielderName = fielder;
 dismissedPlayer.name = `${dismissedPlayer.name} (${dismissalText})`;

 inn.currentPartnership = {
 batter1: '',
 batter2: '',
 runs: 0,
 balls: 0,
 };

 // Bring in incoming batter
 if (inn.totalWickets < this.maxWickets) {
  // L4: if the named incoming batter is a retired-hurt player from
  // this innings, resume THAT record (runs and balls intact) instead
  // of consuming a fresh slot, which would split his innings across
  // two records. Deterministic from state + name, so event replay
  // reproduces it exactly.
  const resumeIdx = newBatsmanName ? this.findRetiredHurtIndex(inn, newBatsmanName) : -1;
  if (resumeIdx >= 0) {
   this.applyResumption(inn, resumeIdx);
   if (isStrikerOut) {
   inn.strikerIdx = resumeIdx;
   } else {
   inn.nonStrikerIdx = resumeIdx;
   }
  } else if (inn.nextPlayerIdx < inn.players.length) {
  const defaultIncomingName = inn.players[inn.nextPlayerIdx]?.name?.trim() || `Batter ${inn.nextPlayerIdx + 1}`;
  const incomingName = newBatsmanName?.trim() || defaultIncomingName;
  inn.players[inn.nextPlayerIdx] = {
   ...inn.players[inn.nextPlayerIdx],
   name: incomingName,
   // Phase 1: an explicitly selected incoming batter's stable id
   // wins; otherwise F9-β3 applies — stamp the identity when the
   // incoming batter is a squad member; free-typed names keep
   // no playerId.
   playerId: newBatsmanId || this.squadPlayerId(inn.team, incomingName),
   // The wicket flow's RHB/LHB toggle: an explicit hand wins over
   // the placeholder record's Right-hand default; absent keeps the
   // default (legacy balls replay exactly as before). The
   // retired-hurt resume branch above deliberately does NOT take
   // this — a resumed batter keeps the hand he first came in with.
   battingHand: newBatsmanHand ?? inn.players[inn.nextPlayerIdx].battingHand,
  };

 if (isStrikerOut) {
 inn.strikerIdx = inn.nextPlayerIdx;
 } else {
 inn.nonStrikerIdx = inn.nextPlayerIdx;
 }
 inn.nextPlayerIdx++;
  }
 }

 this.syncPartnershipPair(inn);

 // MCC Law 18.11: On Caught, the incoming batter always faces the next delivery
 const isCaught = dismissalType === 'Caught';
 if (!isCaught && runsScored % 2 === 1) {
 this.swapStrikeInternal();
 }
 } else {
 // ── NON-WICKET DELIVERY LOG ──
 if (isWide) {
 this.appendThisOverLog(inn, `Wd${runsScored > 0 ? runsScored : ''}`);
 } else if (isNoBall) {
 this.appendThisOverLog(inn, `Nb${runsScored > 0 ? runsScored : ''}`);
 } else if (isByes) {
 this.appendThisOverLog(inn, `B${runsScored > 0 ? runsScored : ''}`);
 } else if (isLegByes) {
 this.appendThisOverLog(inn, `LB${runsScored > 0 ? runsScored : ''}`);
 } else {
 this.appendThisOverLog(inn, runsScored.toString());
 }

 if (runsScored % 2 === 1) {
 this.swapStrikeInternal();
 }
 }

 inn.oversString = oversString(inn.totalBalls);

 // ── OVER COMPLETION LOGIC ──
 const isCompletedOver = isLegalBall && inn.totalBalls > 0 && inn.totalBalls % 6 === 0;
 if (isCompletedOver) {
 inn.lastCompletedOverBowlerIdx = inn.currentBowlerIdx;
 const completedLog = [...inn.thisOverLog];

 // Bug Hunt 6 BH6-50: attribute the completed over per bowler.
 // A mid-over change (injury) splits the over: the old code
 // credited the FULL 6-ball log — and a maiden for a scoreless
 // over — to whoever bowled the last ball. Entries are grouped
 // by the bowler stamped when they were appended
 // (appendThisOverLog); innings states persisted before the
 // parallel array existed fall back to the finishing bowler for
 // every entry (the pre-fix behaviour for those records).
 const attribution = inn.thisOverBowlerIdxs ?? [];
 const logByBowler = new Map<number, string[]>();
 completedLog.forEach((entry, i) => {
  const stamped = attribution[i];
  const bowlerIdx =
   typeof stamped === 'number' && inn.bowlers[stamped] ? stamped : inn.currentBowlerIdx;
  const arr = logByBowler.get(bowlerIdx);
  if (arr) arr.push(entry);
  else logByBowler.set(bowlerIdx, [entry]);
 });

 // Maiden check: 0 runs scored in this over AND one bowler
 // bowled all of it — a split over is nobody's maiden.
 if (logByBowler.size === 1 && this.runsChargedToBowlerForOver(completedLog) === 0) {
 const onlyBowlerIdx = logByBowler.keys().next().value as number;
 inn.bowlers[onlyBowlerIdx].maidens++;
 }

 const completedOverNumber = Math.floor(inn.totalBalls / 6);
 for (const [bowlerIdx, log] of logByBowler) {
  inn.bowlers[bowlerIdx].overHistory.push({
  overNumber: completedOverNumber,
  log,
  });
 }

 if (!this.isInningsOver) {
 this.swapStrikeInternal();
 inn.isOverComplete = true;
 }
 }

 this.updatedAt = new Date().toISOString();

 this.emitEvent('BALL_SCORED', {
 inningsNumber: inn.inningsNumber,
 overNumber: Math.floor((inn.totalBalls - (isLegalBall ? 1 : 0)) / 6) + 1,
 ballNumber: inn.thisOverLog.length,
 runsScored,
 totalRunsGained,
 isWide,
 isNoBall,
 isByes,
 isLegByes,
 isWicket,
 isLegalBall,
 dismissalType,
 striker: facerName,
 dismissedBatter: dismissedBatterName,
 bowler: inn.bowlers[inn.currentBowlerIdx].name,
 // Phase 1 (Player ID): stable-id stamps, present only when the
 // record carries one (never an empty string, never the
 // positional p_…/b_… id) — legacy/guest balls stay name-only.
 ...(facerPlayerId ? { strikerPlayerId: facerPlayerId } : {}),
 ...(bowlerPlayerId ? { bowlerPlayerId } : {}),
 ...(dismissedPlayerId ? { dismissedPlayerId } : {}),
 score: inn.totalRuns,
 wickets: inn.totalWickets,
 overs: inn.oversString,
 ...(shotZone !== undefined ? { shotZone } : {}),
 ballInput: {
  runsScored,
  isWide,
  isNoBall,
  isByes,
  isLegByes,
  isWicket,
  dismissalType,
  fielderName,
  newBatsmanName,
  newBatsmanId,
  newBatsmanHand,
  isStrikerOut,
  ...(retireHurtTargetIdx >= 0 ? { isRetiredHurt: true } : {}),
  ...(shotZone !== undefined ? { shotZone } : {}),
 },
 });

 // C-M6 (cont.): apply the retirement AFTER the ball event so the
 // stored log stays a pure ball-by-ball record — replay reaches
 // the same state by re-running this conversion from ballInput.
 if (retireHurtTargetIdx >= 0) {
  this.applyRetiredHurt(retireHurtTargetIdx);
 }
 }

 /**
  * Bug Hunt 6 BH6-50: the ONLY way entries enter the current
  * over's log — each entry is stamped with the bowler index
  * responsible for it, so an over split by a mid-over bowler
  * change can be attributed correctly at completion (maiden and
  * overHistory). The parallel array follows thisOverLog's exact
  * lifecycle (reset together in changeBowler at a boundary).
  */
 private appendThisOverLog(inn: InningsData, entry: string): void {
  inn.thisOverLog.push(entry);
  if (!inn.thisOverBowlerIdxs) inn.thisOverBowlerIdxs = [];
  inn.thisOverBowlerIdxs.push(inn.currentBowlerIdx);
 }

 /**
  * Total RUNS SCORED in an over, parsed from its log — used only for the
  * maiden check (a maiden is a scoreless over). This is deliberately NOT
  * "runs charged to the bowler": byes and leg-byes are not charged to the
  * bowler's figures, but they ARE runs, so they break a maiden. Completed
  * runs on a run out (encoded as `${runs}+W`) count for the same reason.
  * Penalty entries (`+5P`/`-5P`) are team penalties, not runs scored off
  * the over, so they do not affect the maiden.
  */
 private runsChargedToBowlerForOver(log: string[]): number {
 let total = 0;
 for (const ball of log) {
 if (ball === 'W' || ball === 'Out' || ball.startsWith('W-') || ball.startsWith('Retire') || ball.includes('P')) {
 continue;
 }
 if (ball.startsWith('Wd')) {
 const extra = parseInt(ball.replace('Wd', ''), 10) || 0;
 total += (this.advancedSettings.wideRun || 1) + extra;
 } else if (ball.startsWith('Nb')) {
 total += (this.advancedSettings.noBallRun || 1);
 if (!ball.includes('B') && !ball.includes('LB')) {
  const extra = parseInt(ball.replace('Nb', ''), 10) || 0;
  total += extra;
 }
 } else if (ball.startsWith('LB') || ball.startsWith('B')) {
 // Byes / leg-byes: 'B2', 'LB1', 'B+2+W', 'LB+W' — extract the run count.
 const m = ball.match(/^[A-Z]+[+]?(\d+)?/);
 total += m && m[1] ? parseInt(m[1], 10) : 0;
 } else {
 // Plain runs ('0'..'6') and run-out-with-runs entries ('2+W'):
 // parseInt reads the leading number in both cases.
 total += parseInt(ball, 10) || 0;
 }
 }
 return total;
 }

 /**
  * Validates cricket scoring invariants after deliveries
  */
 public validateScoringInvariants(): { valid: boolean; errors: string[] } {
 const errors: string[] = [];
 const inn = this.currentInnings;

 // Invariant 1: Team total runs == batter runs + extras
 const totalBatterRuns = inn.players.reduce((sum, p) => sum + (p.runs || 0), 0);
 const totalExtras =
  (inn.wideRuns || 0) +
  (inn.nbRuns || 0) +
  (inn.byeRuns || 0) +
  (inn.lbRuns || 0) +
  (inn.penaltyRuns || 0);
 if (inn.totalRuns !== totalBatterRuns + totalExtras) {
  errors.push(
   `Team runs invariant violated: totalRuns (${inn.totalRuns}) !== batterRuns (${totalBatterRuns}) + extras (${totalExtras})`
  );
 }

 // Invariant 2: Legal balls == bowler ballsBowled sum
 const totalBowlerBalls = inn.bowlers.reduce((sum, b) => sum + (b.ballsBowled || 0), 0);
 if (inn.totalBalls !== totalBowlerBalls) {
  errors.push(
   `Balls invariant violated: totalBalls (${inn.totalBalls}) !== bowlerBalls (${totalBowlerBalls})`
  );
 }

 // Invariant 3: Wickets count consistency. Retired-hurt departures
 // also leave a fall-of-wicket entry but are NOT dismissals (F1), so
 // only genuine dismissal entries may be compared against
 // totalWickets — counting all entries false-positives on exactly
 // the innings F1/L4 made legal (audit fix L5).
 const dismissalFowCount = inn.fallOfWickets.filter(
  (f) => !isRetiredHurtFallOfWicket(f)
 ).length;
 if (dismissalFowCount > inn.totalWickets) {
  errors.push(
   `Wickets invariant violated: dismissal fallOfWickets (${dismissalFowCount}) > totalWickets (${inn.totalWickets})`
  );
 }

 return { valid: errors.length === 0, errors };
 }

 /**
 * Transitions from 1st Innings to 2nd Innings
 */
 public startSecondInnings(
 strikerName?: string,
 nonStrikerName?: string,
 bowlerName?: string,
 strikerHand?: BattingHand,
 nonStrikerHand?: BattingHand,
 // Phase 1 (Player ID): stable ids of the selected openers/bowler
 // when known (see createEmptyInnings' openerIds).
 openerIds?: {
  strikerPlayerId?: string;
  nonStrikerPlayerId?: string;
  bowlerPlayerId?: string;
 }
): void {
 if (this.isTerminal || this.currentInningsNumber !== 1) return;

 // Bug hunt 3 C3-3: snapshot before mutating (the audit fix L1
 // pattern) so undo() can restore the completed first innings AND
 // prune the INNINGS_STARTED event below — previously this took no
 // snapshot and INNINGS_STARTED was not actionable, so an undo at
 // the innings break restored the pre-last-ball snapshot live while
 // INNINGS_STARTED stayed in the log, and any later rebuild
 // resurrected innings 2 with a wrong target.
 this.saveSnapshot();
 this.targetScore = this.firstInnings.totalRuns + 1;
 this.currentInningsNumber = 2;

 this.secondInnings = this.createEmptyInnings(
 2,
 this.firstInnings.bowlingTeam, // Team swap
 this.firstInnings.team,
 strikerName,
 nonStrikerName,
 bowlerName,
 strikerHand,
 nonStrikerHand,
 openerIds
 );

 // Bug hunt C-2: penalty runs awarded against the first-innings
 // batting side belong to THIS innings' team — credit them now
 // that the innings exists (see awardPenaltyRuns).
 const deferredPenalty = this.firstInnings.penaltyRunsAgainst || 0;
 if (deferredPenalty > 0) {
  this.secondInnings.penaltyRuns += deferredPenalty;
  this.secondInnings.totalRuns += deferredPenalty;
 }

 this.emitEvent('INNINGS_STARTED', {
 inningsNumber: 2,
 battingTeam: this.secondInnings.team,
 targetScore: this.targetScore,
 strikerName,
 nonStrikerName,
 bowlerName,
 strikerHand,
 nonStrikerHand,
 ...(openerIds?.strikerPlayerId ? { strikerPlayerId: openerIds.strikerPlayerId } : {}),
 ...(openerIds?.nonStrikerPlayerId ? { nonStrikerPlayerId: openerIds.nonStrikerPlayerId } : {}),
 ...(openerIds?.bowlerPlayerId ? { bowlerPlayerId: openerIds.bowlerPlayerId } : {}),
 });
 }

/**
 * Evaluates match outcome according to MCC Law 16 (The Result)
 */
 public calculateResult(): MatchResultDetails {
 if (this.status === 'ABANDONED') {
  return {
   isCompleted: true,
   resultType: 'NO_RESULT',
   marginType: 'NONE',
   margin: 0,
   resultText: 'Match Abandoned (No Result)',
  };
 }

 if (this.currentInningsNumber < 2 || !this.secondInnings) {
 return {
 isCompleted: false,
 resultType: 'IN_PROGRESS',
 marginType: 'NONE',
 margin: 0,
 resultText: 'Match in Progress',
 };
 }

 const inn1Runs = this.firstInnings.totalRuns;
 const inn2Runs = this.secondInnings.totalRuns;
 const inn2Wickets = this.secondInnings.totalWickets;
 const team1 = this.firstInnings.team;
 const team2 = this.secondInnings.team;
 const target = this.targetScore > 0 ? this.targetScore : inn1Runs + 1;
 const parScore = target - 1;
 const isDls = Boolean(this.advancedSettings?.dlsApplied);
 const dlsSuffix = isDls ? ' (DLS Method)' : '';

 // Audit fix M5: a match CONCLUDED on DLS par score (rain abandonment
 // via concludeMatchWithDls) records its outcome in
 // advancedSettings.dlsParScore. Honour that record here so the
 // result is reproducible from state alone — critically after an
 // event replay, where the chase is still mid-innings and the
 // generic branches below would report IN_PROGRESS or measure
 // against the unrevised target. dlsParScore is set ONLY by
 // concludeMatchWithDls (applyDlsTarget never sets it, resetDls
 // clears it), so naturally completed DLS-target matches are
 // unaffected and keep flowing through the branches below.
 if (
  // A2 re-derive: dlsParScore is set ONLY by a DLS conclusion,
  // so its presence IS the terminal record — honour it without
  // requiring the status stamp completeMatch used to force.
  isDls &&
  typeof this.advancedSettings?.dlsParScore === 'number'
 ) {
  const dlsPar = this.advancedSettings.dlsParScore;
  if (inn2Runs > dlsPar) {
   const margin = inn2Runs - dlsPar;
   return {
    isCompleted: true,
    resultType: 'WIN',
    winner: team2,
    loser: team1,
    marginType: 'RUNS',
    margin,
    resultText: `${team2} won by ${margin} run${margin === 1 ? '' : 's'} (DLS Method)`,
   };
  }
  if (inn2Runs < dlsPar) {
   const margin = dlsPar - inn2Runs;
   return {
    isCompleted: true,
    resultType: 'WIN',
    winner: team1,
    loser: team2,
    marginType: 'RUNS',
    margin,
    resultText: `${team1} won by ${margin} run${margin === 1 ? '' : 's'} (DLS Method)`,
   };
  }
  return {
   isCompleted: true,
   resultType: 'TIE',
   winner: undefined,
   loser: undefined,
   marginType: 'NONE',
   margin: 0,
   resultText: 'Match Tied (DLS Method)',
  };
 }

 // Condition 1: Chasing side has reached or exceeded target (Win by Wickets)
 if (inn2Runs >= target) {
 const wicketsRemaining = Math.max(0, this.maxWickets - inn2Wickets);
 const ballsRemaining = Math.max(0, this.totalOvers * 6 - this.secondInnings.totalBalls);
 const resultText = `${team2} won by ${wicketsRemaining} wicket${wicketsRemaining === 1 ? '' : 's'}${dlsSuffix}`;
 return {
 isCompleted: true,
 resultType: 'WIN',
 winner: team2,
 loser: team1,
 marginType: 'WICKETS',
 margin: wicketsRemaining,
 resultText,
 ballsRemaining,
 };
 }

 // If second innings has not ended yet, the match is still underway
 if (!this.isInningsOver) {
 return {
 isCompleted: false,
 resultType: 'IN_PROGRESS',
 marginType: 'NONE',
 margin: 0,
 resultText: 'Match in Progress',
 };
 }

 // Second innings is completed (all out or scheduled overs exhausted)
 if (inn2Runs === parScore) {
 // MCC Law 16.5.1: Scores equal at end of match -> Match Tied
 return {
 isCompleted: true,
 resultType: 'TIE',
 winner: undefined,
 loser: undefined,
 marginType: 'NONE',
 margin: 0,
 resultText: isDls ? 'Match Tied (DLS Method)' : 'Match Tied',
 };
 } else if (inn2Runs < parScore) {
 // Defending team won by runs
 const runsMargin = parScore - inn2Runs;
 const resultText = `${team1} won by ${runsMargin} run${runsMargin === 1 ? '' : 's'}${dlsSuffix}`;
 return {
 isCompleted: true,
 resultType: 'WIN',
 winner: team1,
 loser: team2,
 marginType: 'RUNS',
 margin: runsMargin,
 resultText,
 };
 } else {
 // Safety fallback: inn2Runs > parScore (which would be inn2Runs >= target)
 const wicketsRemaining = Math.max(0, this.maxWickets - inn2Wickets);
 const ballsRemaining = Math.max(0, this.totalOvers * 6 - this.secondInnings.totalBalls);
 const resultText = `${team2} won by ${wicketsRemaining} wicket${wicketsRemaining === 1 ? '' : 's'}${dlsSuffix}`;
 return {
 isCompleted: true,
 resultType: 'WIN',
 winner: team2,
 loser: team1,
 marginType: 'WICKETS',
 margin: wicketsRemaining,
 resultText,
 ballsRemaining,
 };
 }
 }

 /**
  * Automatically calculates DLS revised target or par score based on current match state.
  */
 public autoCalculateDlsTarget(revisedTotalOvers?: number): DlsCalculationResult {
  const originalOvers = this.advancedSettings?.originalTotalOvers || this.totalOvers;
  const matchType = (originalOvers <= 20 ? 'T20' : 'ODI') as 'T20' | 'ODI';
  const inn1Runs = this.firstInnings?.totalRuns ?? 0;
  const team2Overs = revisedTotalOvers ?? this.totalOvers;
  // Audit fix M1: convert balls to cricket overs NOTATION (63 balls
  // -> 10.3). Passing totalBalls / 6 (decimal overs) made the DLS
  // parser read a .5 fraction as 5 balls whenever balls % 6 === 3,
  // overstating overs bowled by 2 balls.
  const inn2Bowled = this.secondInnings
   ? DlsEngine.ballsToOversNotation(this.secondInnings.totalBalls)
   : 0;
  const inn2Wkts = this.secondInnings ? this.secondInnings.totalWickets : 0;
  const inn2Runs = this.secondInnings ? this.secondInnings.totalRuns : 0;

  return DlsEngine.calculate({
   originalOvers,
   team1TotalRuns: inn1Runs,
   team2OversAvailable: team2Overs,
   team2WicketsLost: inn2Wkts,
   team2CurrentOversBowled: inn2Bowled,
   team2CurrentRuns: inn2Runs,
   matchType,
  });
 }

 /**
  * Applies revised DLS target to the match and updates engine state.
  */
 public applyDlsTarget(
  revisedTarget: number,
  revisedTotalOvers: number,
  resources?: {
   team1ResourcePct: number;
   team2ResourcePct: number;
   g50: number;
  },
 ): void {
  if (this.isTerminal) return;
  // Audit fix L1: snapshot before mutating so undo() restores the
  // pre-DLS state AND prunes this event — without it, undo popped an
  // earlier ball's snapshot while DLS_TARGET_APPLIED stayed in the
  // log, silently diverging state from the event stream.
  this.saveSnapshot();
  const originalOvers = this.advancedSettings?.originalTotalOvers || this.totalOvers;

  // Production Readiness 2026-12-16 (A4): freeze the resource
  // percentages at apply time. First application: the caller's
  // calculation (the modal's, threaded through) or, for direct
  // callers, a fresh calculation from current state. A FURTHER
  // interruption (revised overs shrink again while a frozen R2
  // exists) accumulates: cumulative R2 loses only the resource
  // between the old and new remaining overs at the CURRENT
  // wickets, and the target is re-derived from the frozen
  // percentages — a scratch calculation would revalue the first
  // interruption at today's wickets and hand back resource the
  // chase never had.
  const prev = this.advancedSettings;
  const hasFrozen =
   prev?.dlsApplied &&
   typeof prev.dlsTeam1ResourcePct === 'number' &&
   typeof prev.dlsTeam2ResourcePct === 'number' &&
   typeof prev.dlsG50 === 'number';
  const prevRevisedOvers = prev?.dlsRevisedOvers ?? this.totalOvers;
  let frozenR1: number;
  let frozenR2: number;
  let frozenG50: number;
  let effectiveTarget = revisedTarget;
  if (hasFrozen && revisedTotalOvers < prevRevisedOvers) {
   const bowledDecimal = (this.secondInnings?.totalBalls ?? 0) / 6;
   const wickets = this.secondInnings?.totalWickets ?? 0;
   const remBefore = Math.max(0, prevRevisedOvers - bowledDecimal);
   const remAfter = Math.max(0, revisedTotalOvers - bowledDecimal);
   const lost = Math.max(
    0,
    DlsEngine.resourceRemainingDecimal(remBefore, wickets) -
     DlsEngine.resourceRemainingDecimal(remAfter, wickets),
   );
   frozenR1 = prev.dlsTeam1ResourcePct as number;
   frozenR2 = Math.max(
    0.5,
    Number(((prev.dlsTeam2ResourcePct as number) - lost).toFixed(2)),
   );
   frozenG50 = prev.dlsG50 as number;
   effectiveTarget = DlsEngine.targetFromResources(
    this.firstInnings?.totalRuns ?? 0,
    frozenR1,
    frozenR2,
    frozenG50,
   );
  } else if (
   resources &&
   Number.isFinite(resources.team1ResourcePct) &&
   Number.isFinite(resources.team2ResourcePct) &&
   Number.isFinite(resources.g50)
  ) {
   frozenR1 = resources.team1ResourcePct;
   frozenR2 = resources.team2ResourcePct;
   frozenG50 = resources.g50;
  } else {
   const calc = this.autoCalculateDlsTarget(revisedTotalOvers);
   frozenR1 = calc.team1ResourcePct;
   frozenR2 = calc.team2ResourcePct;
   frozenG50 = calc.g50;
  }

  this.targetScore = effectiveTarget;
  this.totalOvers = revisedTotalOvers;
  this.advancedSettings = {
   ...this.advancedSettings,
   originalTotalOvers: originalOvers,
   dlsApplied: true,
   dlsRevisedTarget: effectiveTarget,
   dlsRevisedOvers: revisedTotalOvers,
   dlsTeam1ResourcePct: frozenR1,
   dlsTeam2ResourcePct: frozenR2,
   dlsG50: frozenG50,
  };
  this.updatedAt = new Date().toISOString();

  this.emitEvent('DLS_TARGET_APPLIED', {
   originalOvers,
   revisedTotalOvers,
   revisedTarget: effectiveTarget,
   team1ResourcePct: frozenR1,
   team2ResourcePct: frozenR2,
   g50: frozenG50,
  });
 }

 /**
  * Resets or disables DLS settings on the match, restoring original overs and base target.
  */
 public resetDls(): void {
  if (this.isTerminal) return;
  // Audit fix L1: snapshot before mutating (see applyDlsTarget).
  this.saveSnapshot();
  const originalOvers = this.advancedSettings?.originalTotalOvers || this.totalOvers;
  this.totalOvers = originalOvers;

  // Production Readiness 2026-12-16 (A6): base target is ALWAYS
  // first-innings runs + 1 — a 0 all-out first innings still
  // sets a target of 1, never 0.
  this.targetScore = (this.firstInnings?.totalRuns ?? 0) + 1;

  const effectiveBowlingMode = BowlingLimiter.resolveMode(
   this.totalOvers,
   this.advancedSettings?.bowlingLimitMode,
   this.advancedSettings?.isManualLimitEnabled
  );
  const effectiveMaxOvers = BowlingLimiter.calculateMaxOvers(this.totalOvers, {
   mode: effectiveBowlingMode,
   customMaxOvers: this.advancedSettings?.manualOverLimit,
   isManualLimitEnabled: effectiveBowlingMode === 'custom' || this.advancedSettings?.isManualLimitEnabled,
  });

  this.advancedSettings = {
   ...this.advancedSettings,
   dlsApplied: false,
   dlsRevisedTarget: undefined,
   dlsRevisedOvers: undefined,
   dlsParScore: undefined,
   dlsAbandonReason: undefined,
   dlsTeam1ResourcePct: undefined,
   dlsTeam2ResourcePct: undefined,
   dlsG50: undefined,
   maxOversPerBowler: effectiveMaxOvers,
  };
  this.updatedAt = new Date().toISOString();

  this.emitEvent('DLS_RESET', {
   originalOvers,
   restoredTarget: this.targetScore,
  });
 }

 /**
  * Concludes the match based on DLS Par Score when play is abandoned due to weather.
  */
 public concludeMatchWithDls(): MatchResultDetails {
  if (this.currentInningsNumber !== 2 || !this.secondInnings) {
   throw new Error('DLS match conclusion is only applicable during the second innings.');
  }

  // Bug hunt C-6: conclusion is terminal and idempotent. If the
  // log already holds a MATCH_COMPLETED, re-deriving the outcome
  // must not emit a second terminal event (the score page's
  // completion check re-enters completion right after a DLS
  // conclusion). calculateResult honours the recorded DLS par
  // score, so the outcome is unchanged.
  if (this.events.some((e) => e.type === 'MATCH_COMPLETED')) {
   return this.calculateResult();
  }

  const originalOvers = this.advancedSettings?.originalTotalOvers || this.totalOvers;
  const matchType = (originalOvers <= 20 ? 'T20' : 'ODI') as 'T20' | 'ODI';
  const inn1Runs = this.firstInnings.totalRuns;
  const inn2Runs = this.secondInnings.totalRuns;
  const inn2Wickets = this.secondInnings.totalWickets;
  const inn2Bowled = DlsEngine.ballsToOversNotation(this.secondInnings.totalBalls);

  const scratch = DlsEngine.calculate({
   originalOvers,
   team1TotalRuns: inn1Runs,
   team2OversAvailable: this.totalOvers,
   team2WicketsLost: inn2Wickets,
   team2CurrentOversBowled: inn2Bowled,
   team2CurrentRuns: inn2Runs,
   matchType,
  });

  // Production Readiness 2026-12-16 (A4): when a DLS target was
  // APPLIED earlier, its resource percentages were frozen then
  // (cumulative across interruptions). Concluding from a scratch
  // calculation revalues the interruption loss at TODAY'S
  // wickets — wickets lost since the rain would retroactively
  // shrink the loss and inflate par. Judge from the frozen
  // resource instead; the scratch result still supplies the
  // minimum-overs verdict. No prior apply (conclude is the first
  // DLS act) keeps the single-interruption scratch path.
  const frozen = this.advancedSettings;
  const hasFrozen =
   frozen?.dlsApplied &&
   typeof frozen.dlsTeam1ResourcePct === 'number' &&
   typeof frozen.dlsTeam2ResourcePct === 'number' &&
   typeof frozen.dlsG50 === 'number';
  const dls = hasFrozen
   ? {
      ...scratch,
      ...(() => {
       const frozenPar = DlsEngine.parFromFrozenResource({
        team1Runs: inn1Runs,
        team1ResourcePct: frozen.dlsTeam1ResourcePct as number,
        team2ResourcePct: frozen.dlsTeam2ResourcePct as number,
        g50: frozen.dlsG50 as number,
        oversRemainingDecimal: Math.max(
         0,
         this.totalOvers - this.secondInnings.totalBalls / 6,
        ),
        wicketsLost: inn2Wickets,
       });
       return {
        parScore: frozenPar.parScore,
        // The target in force is the applied one (a manual modal
        // tweak survives); only fall back to the frozen-derived
        // target when no applied target is recorded.
        revisedTarget:
         this.targetScore > 0 ? this.targetScore : frozenPar.revisedTarget,
       };
      })(),
     }
   : scratch;

  // Bug Hunt 6 BH6-07: a conclusion judges the chase that ACTUALLY
  // happened. DlsEngine.calculate's minimum-overs check falls back
  // to the SCHEDULED overs when zero balls have been bowled (that
  // fallback is correct for pre-chase target calculations, which
  // existing pins cover) — but a chase that faced no ball at all
  // can never produce a result: with 0 balls the par is 0 and the
  // score 0, so the verdict path below recorded a TIE for a match
  // that was simply washed out. Zero balls faced forces the
  // no-result branch regardless of the scheduled-overs fallback.
  if (!dls.isMinimumOversMet || this.secondInnings.totalBalls === 0) {
   // Minimum overs threshold not reached (e.g. < 5 in T20, < 20 in ODI)
   // Correctness audit finding 4 (2026-11-11): this path used
   // to mutate with NO event and NO snapshot, so the persisted
   // scorecard said ABANDONED while the event log contained
   // nothing that reproduces it — any replay-from-events
   // (undo fallback, ball edit, cross-device rebuild)
   // resurrected the match as IN_PROGRESS. Snapshot first (as
   // applyDlsTarget/resetDls do), then mutate, then emit the
   // terminal event, mirroring the success path below;
   // fromEvents maps the NO_RESULT payload back to ABANDONED.
   this.saveSnapshot();
   const abandonReason = `Match abandoned due to rain before minimum ${dls.minimumOversRequired} overs were completed.`;
   this.status = 'ABANDONED';
   this.advancedSettings = {
    ...this.advancedSettings,
    dlsApplied: true,
    dlsAbandonReason: abandonReason,
   };
   this.updatedAt = new Date().toISOString();
   this.emitEvent('MATCH_COMPLETED', {
    winner: undefined,
    loser: undefined,
    resultType: 'NO_RESULT',
    result: 'Match Abandoned',
    dlsApplied: true,
    parScore: dls.parScore,
    dlsAbandonReason: abandonReason,
   });
   return this.calculateResult();
  }

  // Minimum overs satisfied! Determine legal DLS winner
  const team1 = this.firstInnings.team;
  const team2 = this.secondInnings.team;
  const parScore = dls.parScore;

  // Bug hunt C-6: snapshot before mutating, like the abandon path
  // above — this path previously mutated with no snapshot, so
  // state and log could diverge on the completion path.
  this.saveSnapshot();
  this.status = 'COMPLETED';
  this.advancedSettings = {
   ...this.advancedSettings,
   dlsApplied: true,
   dlsRevisedTarget: dls.revisedTarget,
   dlsParScore: parScore,
   dlsRevisedOvers: this.totalOvers,
  };
  this.updatedAt = new Date().toISOString();

  let outcome: MatchResultDetails;

  if (inn2Runs > parScore) {
   const margin = inn2Runs - parScore;
   outcome = {
    isCompleted: true,
    resultType: 'WIN',
    winner: team2,
    loser: team1,
    marginType: 'RUNS',
    margin,
    resultText: `${team2} won by ${margin} run${margin === 1 ? '' : 's'} (DLS Method)`,
   };
  } else if (inn2Runs < parScore) {
   const margin = parScore - inn2Runs;
   outcome = {
    isCompleted: true,
    resultType: 'WIN',
    winner: team1,
    loser: team2,
    marginType: 'RUNS',
    margin,
    resultText: `${team1} won by ${margin} run${margin === 1 ? '' : 's'} (DLS Method)`,
   };
  } else {
   outcome = {
    isCompleted: true,
    resultType: 'TIE',
    marginType: 'NONE',
    margin: 0,
    resultText: 'Match Tied (DLS Method)',
   };
  }

  this.emitEvent('MATCH_COMPLETED', {
   winner: outcome.winner,
   loser: outcome.loser,
   resultType: outcome.resultType,
   result: outcome.resultText,
   marginType: outcome.marginType,
   margin: outcome.margin,
   dlsApplied: true,
   parScore,
  });

  return outcome;
 }

 /**
 * Concludes the match and calculates winner, margin, and Man of the Match
 */
 public completeMatch(): MatchScorecard {
 // Production Readiness 2026-12-16 (A2): re-derive, never force.
 // The old body stamped COMPLETED first and calculated second,
 // so a match that was not actually complete (mid-chase call,
 // historical edit that un-completed it, replay of a terminal
 // event against corrected balls) was recorded COMPLETED with
 // an in-progress outcome. Now the outcome decides: only a
 // genuinely completed result (or a recorded DLS par / abandon)
 // earns the terminal status and event.
 const outcome = this.calculateResult();
 if (!outcome.isCompleted) {
  return this.toScorecard();
 }
 if (this.status !== 'ABANDONED') {
  this.status = 'COMPLETED';
 }
 this.updatedAt = new Date().toISOString();

 // Bug hunt C-6: MATCH_COMPLETED must be unique in the log. The
 // DLS conclude flow already emitted it (and set status), after
 // which the score page's completion check calls completeMatch()
 // again — that second call still re-derives the outcome for the
 // returned scorecard, but it must not emit a duplicate terminal
 // event. (Replay is unaffected: fromEvents reaches this method
 // while the terminal event is still being rebuilt, so the emit
 // below is what re-creates it in the replayed log.)
 if (!this.events.some((e) => e.type === 'MATCH_COMPLETED')) {
  this.emitEvent('MATCH_COMPLETED', {
  winner: outcome.winner,
  loser: outcome.loser,
  resultType: outcome.resultType,
  result: outcome.resultText,
  marginType: outcome.marginType,
  margin: outcome.margin,
  });
 }

 return this.toScorecard(outcome.winner, outcome.resultText, outcome.loser, outcome.resultType);
 }

 public toScorecard(
 winner?: string,
 result?: string,
 loser?: string,
 resultType?: MatchResultType
 ): MatchScorecard {
 const outcome = this.isMatchCompleted ? this.calculateResult() : null;
 const finalResultType = resultType || outcome?.resultType;
 const finalWinner = winner !== undefined ? winner : outcome?.winner;
 const finalLoser = loser !== undefined ? loser : outcome?.loser;
 const finalResult = result || outcome?.resultText || (this.isMatchCompleted ? 'Match Finished' : undefined);

 const scorecard: MatchScorecard = {
 id: this.id,
 teamA: this.teamA,
 teamB: this.teamB,
 teamASquad: this.advancedSettings.teamASquad,
 teamBSquad: this.advancedSettings.teamBSquad,
 tossWinner: this.tossWinner,
 tossDecision: this.tossDecision,
 totalOvers: this.totalOvers,
 status: this.status,
 currentInnings: this.currentInningsNumber,
 targetScore: this.targetScore,
 advancedSettings: this.advancedSettings,
 firstInnings: JSON.parse(JSON.stringify(this.firstInnings)),
 secondInnings: this.secondInnings ? JSON.parse(JSON.stringify(this.secondInnings)) : undefined,
 winner: finalWinner,
 loser: finalLoser,
 result: finalResult,
 resultType: finalResultType,
 marginType: outcome?.marginType,
 margin: outcome?.margin,
 ballsRemaining: outcome?.ballsRemaining,
 venue: this.venue,
 isPublic: this.isPublic,
 groundId: this.groundId,
 location: this.location,
 createdAt: this.createdAt,
 updatedAt: this.updatedAt,
 // Phase 3.1a: sharing carriage — emitted only when the
 // engine actually holds the state, so scorecards for
 // unshared matches gain no new keys.
 ...(this.userId !== undefined ? { userId: this.userId } : {}),
 ...(this.scorerUids !== undefined ? { scorerUids: [...this.scorerUids] } : {}),
 ...(this.activeScorerUid !== undefined ? { activeScorerUid: this.activeScorerUid } : {}),
 ...(this.activeScorerClaimedAt !== undefined
  ? { activeScorerClaimedAt: this.activeScorerClaimedAt }
  : {}),
 };

 if (
  this.isMatchCompleted &&
  (this.firstInnings || this.secondInnings) &&
  finalResultType !== 'NO_RESULT' &&
  this.status !== 'ABANDONED'
 ) {
  ManOfTheMatchEngine.resolveForMatch(scorecard, { forceRecalculate: true });
 } else {
  scorecard.mom = undefined;
  scorecard.momStats = undefined;
 }

 return scorecard;
 }

 /**
  * Creates a cloned copy of the engine and innings state for
  * React state updates: the innings containers, arrays and ALL
  * player/bowler/fall-of-wicket records are fresh references,
  * so no in-place mutation on the clone (resumption, rename,
  * scoring) can leak into the source engine (Bug Hunt 6
  * BH6-26; the earlier live-records-only sharing — scoring
  * audit H1 — was unsafe for exactly those mutators).
  */
 public clone(): EventSourcedMatchEngine {
  const cloned = Object.create(Object.getPrototypeOf(this)) as EventSourcedMatchEngine;
  Object.assign(cloned, this);
  cloned.advancedSettings = this.advancedSettings ? { ...this.advancedSettings } : ({} as unknown as AdvancedSettings);

  // Bug Hunt 6 BH6-26: clone() deep-copies EVERY player/bowler
  // record and every fall-of-wicket / past-partnership object.
  // An earlier structural-sharing version copied only the live
  // records (crease pair + current bowler) on the theory that
  // scoreBall is copy-on-write — but scoreBall is not the only
  // mutator: applyResumption rewrites a RETIRED batter's record
  // in place (he is by definition not at the crease, so his
  // record was shared) and renamePlayer rewrites ANY player /
  // bowler record and the FoW objects in place. Acting on a
  // clone therefore corrupted the source engine's records —
  // the clone the score page had just replaced kept changing
  // underneath it. Correctness wins over the memo optimization:
  // record counts per innings are tiny (≤ 11 + bowlers), and
  // the copies below are the same per-record copies the live
  // path already made.
  const copyPlayer = (p: Player): Player => ({
   ...p,
   ballLog: p.ballLog ? [...p.ballLog] : [],
   bowlersFaced: p.bowlersFaced ? { ...p.bowlersFaced } : {},
   runsVsBowler: p.runsVsBowler ? { ...p.runsVsBowler } : {},
  });
  const copyBowler = (b: Bowler): Bowler => ({
   ...b,
   overHistory: b.overHistory ? b.overHistory.map((oh) => ({ ...oh, log: [...oh.log] })) : [],
  });

  const cloneInnings = (inn: InningsData): InningsData => ({
   ...inn,
   players: inn.players.map((p) => copyPlayer(p)),
   bowlers: inn.bowlers.map((b) => copyBowler(b)),
   fallOfWickets: inn.fallOfWickets ? inn.fallOfWickets.map((f) => ({ ...f })) : [],
   pastPartnerships: inn.pastPartnerships ? inn.pastPartnerships.map((pp) => ({ ...pp })) : [],
   currentPartnership: inn.currentPartnership
    ? { ...inn.currentPartnership }
    : { batter1: '', batter2: '', runs: 0, balls: 0 },
   thisOverLog: inn.thisOverLog ? [...inn.thisOverLog] : [],
   thisOverBowlerIdxs: inn.thisOverBowlerIdxs ? [...inn.thisOverBowlerIdxs] : [],
  });

  if (this.firstInnings) {
   cloned.firstInnings = cloneInnings(this.firstInnings);
  }
  if (this.secondInnings) {
   cloned.secondInnings = cloneInnings(this.secondInnings);
  }

  cloned.events = [...this.events];
  cloned.snapshots = [...this.snapshots];

  return cloned;
 }

 /**
  * Reconstructs an engine instance from an existing MatchScorecard.
  */
 public static fromScorecard(scorecard: MatchScorecard, events?: DomainEvent[]): EventSourcedMatchEngine {
  const eng = new EventSourcedMatchEngine({
   id: scorecard.id,
   teamA: scorecard.teamA,
   teamB: scorecard.teamB,
   tossWinner: scorecard.tossWinner,
   tossDecision: scorecard.tossDecision,
   totalOvers: scorecard.totalOvers,
   advancedSettings: scorecard.advancedSettings,
   venue: scorecard.venue,
   isPublic: scorecard.isPublic,
   // Phase 3.1a: sharing carriage in from the stored record
   // (absent fields stay absent on the engine).
   userId: scorecard.userId,
   scorerUids: scorecard.scorerUids,
   activeScorerUid: scorecard.activeScorerUid,
   activeScorerClaimedAt: scorecard.activeScorerClaimedAt,
   groundId: scorecard.groundId,
   location: scorecard.location,
   events,
  });

  // Audit fix L4: deep-copy the innings, exactly as the constructor
  // path does. Assigning by reference aliased the caller's scorecard
  // object, so subsequent engine mutations wrote into an object other
  // surfaces may be rendering or about to persist.
  if (scorecard.firstInnings) eng.firstInnings = JSON.parse(JSON.stringify(scorecard.firstInnings));
  if (scorecard.secondInnings) eng.secondInnings = JSON.parse(JSON.stringify(scorecard.secondInnings));
  eng.currentInningsNumber = scorecard.currentInnings;
  eng.targetScore = scorecard.targetScore;
  eng.status = scorecard.status;
  eng.updatedAt = scorecard.updatedAt;
  // Bug hunt 2026-11-26 C-M5: the constructor stamps createdAt as
  // "now"; a resumed match must keep its ORIGINAL creation time or
  // the next persist rewrites it (history day-groups jump).
  if (scorecard.createdAt) eng.createdAt = scorecard.createdAt;

  return eng;
 }

 /**
  * Deterministically reconstructs an authoritative EventSourcedMatchEngine from an event sequence.
  */
 /**
  * Audit 2026-11-10 (day review): legacy hand backfill.
  *
  * Matches created before the hand fix carry MATCH_CREATED /
  * INNINGS_STARTED payloads WITHOUT strikerHand/nonStrikerHand —
  * their stored scorecards hold the correct hands (the old page
  * mutation was saved into the snapshot), but a pure replay rebuilds
  * the openers as Right-hand and the caller then PERSISTS that,
  * destroying the correct values. When a replay is seeded from a
  * live engine (ball edits, the undo fallback), inject the current
  * innings' openers' hands into COPIES of those payloads whenever
  * the fields are absent. Post-fix logs already carry the fields
  * and pass through untouched; the stored log is never mutated.
  */
 private static withBackfilledOpenerHands(
  events: DomainEvent[],
  source: EventSourcedMatchEngine
 ): DomainEvent[] {
  const openerHands = (inn: InningsData | null | undefined) => {
   if (!inn) return null;
   const striker = inn.players[inn.strikerIdx];
   const nonStriker = inn.players[inn.nonStrikerIdx];
   if (!striker || !nonStriker) return null;
   return {
    strikerHand: striker.battingHand,
    nonStrikerHand: nonStriker.battingHand,
   };
  };
  const first = openerHands(source.firstInnings);
  const second = openerHands(source.secondInnings);
  if (!first && !second) return events;
  return events.map((e) => {
   if (e.type === 'MATCH_CREATED' && first) {
    const p = e.payload as Record<string, unknown>;
    if (p && p.strikerHand === undefined && p.nonStrikerHand === undefined) {
     return { ...e, payload: { ...p, ...first } };
    }
   }
   if (e.type === 'INNINGS_STARTED' && second) {
    const p = e.payload as Record<string, unknown>;
    if (p && p.strikerHand === undefined && p.nonStrikerHand === undefined) {
     return { ...e, payload: { ...p, ...second } };
    }
   }
   return e;
  });
 }

 public static fromEvents(events: DomainEvent[]): EventSourcedMatchEngine {
 if (!events || events.length === 0) {
  throw new Error('Cannot reconstruct match: event sequence is empty.');
 }

 const createdEvent = events.find((e) => e.type === 'MATCH_CREATED');
 if (!createdEvent) {
  throw new Error('Cannot reconstruct match: MATCH_CREATED event is missing.');
 }

 const p = createdEvent.payload;
 const chaseEvent = events.find((e) => e.type === 'INNINGS_STARTED' && e.payload?.isChaseMode);

 let engine: EventSourcedMatchEngine;

 if (chaseEvent) {
  engine = EventSourcedMatchEngine.createChaseMatch({
   id: createdEvent.matchId || p.id,
   chasingTeam: chaseEvent.payload.battingTeam || p.teamA,
   defendingTeam: chaseEvent.payload.defendingTeam || p.teamB,
   targetScore: chaseEvent.payload.targetScore || 100,
   totalOvers: chaseEvent.payload.totalOvers || p.totalOvers,
   strikerName: chaseEvent.payload.strikerName || p.strikerName,
   nonStrikerName: chaseEvent.payload.nonStrikerName || p.nonStrikerName,
   bowlerName: chaseEvent.payload.bowlerName || p.bowlerName,
   strikerPlayerId: chaseEvent.payload.strikerPlayerId,
   nonStrikerPlayerId: chaseEvent.payload.nonStrikerPlayerId,
   bowlerPlayerId: chaseEvent.payload.bowlerPlayerId,
   strikerHand: chaseEvent.payload.strikerHand || p.strikerHand,
   nonStrikerHand: chaseEvent.payload.nonStrikerHand || p.nonStrikerHand,
   venue: p.venue,
   groundId: chaseEvent.payload.groundId || p.groundId,
   location: chaseEvent.payload.location || p.location,
   advancedSettings: p.advancedSettings,
  });
  engine.events = [];
  engine.snapshots = [];
  // Finding 5: the replay rebuilds the log from the source
  // events; restart the monotonic counter and re-sync it at
  // every direct push below.
  engine.eventVersionCounter = 0;
 } else {
  engine = new EventSourcedMatchEngine({
   id: createdEvent.matchId || p.id,
   teamA: p.teamA,
   teamB: p.teamB,
   tossWinner: p.tossWinner,
   tossDecision: p.tossDecision,
   totalOvers: p.totalOvers,
   advancedSettings: p.advancedSettings,
   strikerName: p.strikerName,
   nonStrikerName: p.nonStrikerName,
   bowlerName: p.bowlerName,
   strikerPlayerId: p.strikerPlayerId,
   nonStrikerPlayerId: p.nonStrikerPlayerId,
   bowlerPlayerId: p.bowlerPlayerId,
   strikerHand: p.strikerHand,
   nonStrikerHand: p.nonStrikerHand,
   venue: p.venue,
   groundId: p.groundId,
   location: p.location,
  });
  engine.events = [];
  engine.snapshots = [];
  engine.eventVersionCounter = 0;
 }

 // Bug hunt 2026-11-26 C-M5: same createdAt preservation for the
 // replay path — the MATCH_CREATED event's timestamp is the match's
 // true creation time.
 if (createdEvent.timestamp) {
  engine.createdAt = new Date(createdEvent.timestamp).toISOString();
 }

 engine.isReplaying = true;
 try {
 for (const ev of events) {
  if (ev.type === 'MATCH_CREATED') {
   engine.events.push(ev);
   engine.eventVersionCounter = Math.max(engine.eventVersionCounter, ev.version || 0);
   continue;
  }

  if (ev.type === 'INNINGS_STARTED') {
   if (!chaseEvent && ev.payload.inningsNumber === 2 && engine.currentInningsNumber === 1) {
    engine.startSecondInnings(
     ev.payload.strikerName,
     ev.payload.nonStrikerName,
     ev.payload.bowlerName,
     ev.payload.strikerHand,
     ev.payload.nonStrikerHand,
     {
      strikerPlayerId: ev.payload.strikerPlayerId,
      nonStrikerPlayerId: ev.payload.nonStrikerPlayerId,
      bowlerPlayerId: ev.payload.bowlerPlayerId,
     }
    );
   }
   engine.events.push(ev);
   engine.eventVersionCounter = Math.max(engine.eventVersionCounter, ev.version || 0);
   continue;
  }

  if (ev.type === 'BALL_SCORED') {
   const input: BallInput = ev.payload.ballInput || {
    runsScored: ev.payload.runsScored,
    isWide: ev.payload.isWide,
    isNoBall: ev.payload.isNoBall,
    isByes: ev.payload.isByes,
    isLegByes: ev.payload.isLegByes,
    isWicket: ev.payload.isWicket,
    dismissalType: ev.payload.dismissalType,
    fielderName: ev.payload.fielderName,
    newBatsmanName: ev.payload.newBatsmanName,
    newBatsmanId: ev.payload.newBatsmanId,
    newBatsmanHand: ev.payload.newBatsmanHand,
    isStrikerOut: ev.payload.isStrikerOut,
   };

   if (ev.payload.inningsNumber && ev.payload.inningsNumber !== engine.currentInningsNumber) {
    if (ev.payload.inningsNumber === 2 && engine.currentInningsNumber === 1) {
     engine.startSecondInnings();
    }
   }

   engine.scoreBall(input);
   continue;
  }

  if (ev.type === 'BOWLER_CHANGED') {
   engine.changeBowler(ev.payload.bowlerName, ev.payload.bowlerPlayerId, ev.payload.reason ? { reason: ev.payload.reason } : undefined);
   continue;
  }

  if (ev.type === 'STRIKE_SWAPPED') {
   engine.swapStrike(true);
   continue;
  }

  if (ev.type === 'BATTER_RETIRED') {
   engine.retirePlayer(ev.payload.isStriker ?? true, ev.payload.type);
   continue;
  }

  if (ev.type === 'BATTER_RESUMED') {
   engine.resumeRetiredBatter(ev.payload.playerId || ev.payload.player, ev.payload.isStriker ?? true);
   continue;
  }

  if (ev.type === 'PENALTY_AWARDED') {
   engine.awardPenaltyRuns(ev.payload.runs, ev.payload.awardedToBattingTeam, ev.payload.reason);
   continue;
  }

  if (ev.type === 'MATCH_COMPLETED') {
   if (ev.payload?.dlsApplied && ev.payload?.resultType === 'NO_RESULT') {
    // Finding 4: the live conclusion was a DLS abandonment
    // below the minimum overs. Re-running the deterministic
    // conclusion at the identical replayed state lands on the
    // same path and restores ABANDONED; if it ever does not
    // (state drift), the log is authoritative for the terminal
    // state — force it rather than resurrecting the match.
    let concluded = false;
    try {
     engine.concludeMatchWithDls();
     concluded = engine.status === 'ABANDONED';
    } catch {
     concluded = false;
    }
    if (!concluded) {
     engine.status = 'ABANDONED';
     engine.advancedSettings = {
      ...engine.advancedSettings,
      dlsApplied: true,
      dlsAbandonReason:
       ev.payload.dlsAbandonReason ?? engine.advancedSettings.dlsAbandonReason,
     };
    }
   } else if (ev.payload?.dlsApplied) {
    // Audit fix M5: the live conclusion was a DLS par-score
    // decision, not a natural completion — completeMatch() would
    // re-derive it via calculateResult() against the unrevised
    // target and lose it. Re-run the deterministic DLS conclusion
    // at the identical replayed state instead; it restores status,
    // dlsParScore and emits its own MATCH_COMPLETED. (Legacy logs
    // whose MATCH_COMPLETED carries no dlsApplied flag replay
    // exactly as before.)
    let concluded = false;
    try {
     engine.concludeMatchWithDls();
     concluded = engine.status === 'COMPLETED' || engine.status === 'ABANDONED';
    } catch {
     concluded = false;
    }
    if (!concluded) {
     engine.completeMatch();
    }
   } else {
    engine.completeMatch();
   }
   continue;
  }

  if (ev.type === 'DLS_TARGET_APPLIED') {
   engine.applyDlsTarget(
    ev.payload.revisedTarget,
    ev.payload.revisedTotalOvers,
    typeof ev.payload.team1ResourcePct === 'number' &&
     typeof ev.payload.team2ResourcePct === 'number' &&
     typeof ev.payload.g50 === 'number'
     ? {
        team1ResourcePct: ev.payload.team1ResourcePct,
        team2ResourcePct: ev.payload.team2ResourcePct,
        g50: ev.payload.g50,
       }
     : undefined,
   );
   continue;
  }

  if (ev.type === 'DLS_RESET') {
   engine.resetDls();
   if (ev.payload?.restoredTarget !== undefined) {
    engine.targetScore = ev.payload.restoredTarget;
   }
   continue;
  }

  if (ev.type === 'PLAYER_RENAMED') {
   engine.renamePlayer(ev.payload.playerId || ev.payload.oldName, ev.payload.newName);
   continue;
  }

  engine.events.push(ev);
  engine.eventVersionCounter = Math.max(engine.eventVersionCounter, ev.version || 0);
 }
 } finally {
  engine.isReplaying = false;
 }

 return engine;
 }

 /**
  * Wagon Wheel Phase 4: attach (or clear, with zone = undefined) a
  * shot zone on an already-scored ball, identified by its index
  * among the innings' BALL_SCORED events — the same addressing
  * editHistoricalBall uses. The zone lives inside the ball event's
  * payload (top-level stamp + ballInput), so undo removes it with
  * the ball, replay reproduces it from ballInput, and no derived
  * state changes: this is a pure payload annotation, done in place
  * without emitting a new event (an extra event type in the log
  * would have to be replay-proofed for zero benefit). Callers must
  * persist the full event log after a successful attach (the delta
  * saver cannot see an in-place change to an old event).
  * Returns false for an out-of-range index or invalid zone, and
  * (bug hunt 5 D5-5) for a clear that finds no zone stored.
  */
 public setBallShotZone(
  inningsNumber: number,
  ballIndex: number,
  zone: number | undefined
 ): boolean {
  if (inningsNumber !== 1 && inningsNumber !== 2) return false;
  const normalized = zone === undefined ? undefined : normalizeShotZone(zone);
  if (zone !== undefined && normalized === undefined) return false;

  const ballEvents = this.events.filter(
   (e) => e.type === 'BALL_SCORED' && ((e.payload.inningsNumber ?? 1) === inningsNumber)
  );
  if (ballIndex < 0 || ballIndex >= ballEvents.length) return false;

  const target = ballEvents[ballIndex];
  const storedInput = (target.payload.ballInput ?? {}) as BallInput;

  // Bug hunt 5 D5-5: CLEARING (zone === undefined) is always
  // allowed, on any ball. A legacy log can carry a zone on an
  // extra — stamped before the D-LOW-2 stamping refusal existed —
  // and that refusal, written for stamping, also governed this
  // path, leaving the stored zone impossible to remove short of
  // editing the ball (which PRESERVES the ballInput zone, so
  // converting the ball back resurrected it). Clearing reports
  // whether a zone was actually present in either stored spot;
  // with nothing stored there is nothing to do (false).
  if (normalized === undefined) {
   const hadZone =
    target.payload.shotZone !== undefined ||
    storedInput.shotZone !== undefined;
   if (!hadZone) return false;
   const ballInput = { ...storedInput };
   delete target.payload.shotZone;
   delete ballInput.shotZone;
   target.payload.ballInput = ballInput;
   this.updatedAt = new Date().toISOString();
   return true;
  }

  // Bug hunt 4 D-LOW-2: refuse to STAMP a delivery that cannot
  // carry a zone — a wide, byes or leg-byes have no shot direction
  // (the capture flow never arms the picker for them, and every
  // aggregation excludes them). Previously ANY ball, a wide
  // included, could be stamped. The type flags are read from the
  // payload, falling back to its ballInput.
  if (
   !canCarryShotZone({
    isWide: target.payload.isWide ?? storedInput.isWide,
    isByes: target.payload.isByes ?? storedInput.isByes,
    isLegByes: target.payload.isLegByes ?? storedInput.isLegByes,
   })
  ) {
   return false;
  }
  const ballInput = { ...storedInput };
  target.payload.shotZone = normalized;
  ballInput.shotZone = normalized;
  target.payload.ballInput = ballInput;
  this.updatedAt = new Date().toISOString();
  return true;
 }

 /**
  * Historical Ball Editing Engine:
  * Edits a historic delivery and completely replays the entire match deterministically,
  * recalculating totals, wickets, overs, batter/bowler figures, fall of wickets, and awards.
  */
 public editHistoricalBall(
  ballIndex: number,
  inningsNumber: number,
  updatedInput: BallInput
 ): boolean {
  if (inningsNumber !== 1 && inningsNumber !== 2) return false;

  const ballEvents = this.events.filter(
   (e) => e.type === 'BALL_SCORED' && ((e.payload.inningsNumber ?? 1) === inningsNumber)
  );

  if (ballIndex < 0 || ballIndex >= ballEvents.length) {
   return false;
  }

  this.saveSnapshot();

  const targetEvent = ballEvents[ballIndex];
  // Audit fix L6: capture the original payload and the pre-edit event
  // census so a replay that silently drops deliveries (scoreBall's
  // guards return without a signal; changeBowler rejections are
  // ignored by fromEvents) can be detected and the edit refused,
  // instead of adopting a state that no longer matches the log.
  const originalPayload = JSON.parse(JSON.stringify(targetEvent.payload));
  const countEventsByType = (list: DomainEvent[]): Map<string, number> => {
   const counts = new Map<string, number>();
   for (const e of list) counts.set(e.type, (counts.get(e.type) || 0) + 1);
   return counts;
  };
  const expectedCounts = countEventsByType(this.events);
  // INNINGS_STARTED is excluded: fromEvents re-emits it via
  // startSecondInnings AND pushes the source event, so its replayed
  // count legitimately differs by design of the replay path.
  expectedCounts.delete('INNINGS_STARTED');

  // Bug hunt 3 C3-1: a Retired Hurt ball's stored ballInput carries
  // isRetiredHurt (the C-M6 conversion stamps it there), but the edit
  // modal pre-fills isWicket=false for it — the engine stores the
  // post-conversion value — so an edit payload rebuilt from the modal
  // alone loses the retirement and the replay silently un-retires the
  // batter, re-attributing the replacement's runs to him. Preserve the
  // retirement here: when the stored ball was a retirement and the
  // edit does not explicitly turn it into a genuine dismissal (a
  // wicket with a non-'Retired Hurt' dismissal type), carry
  // isRetiredHurt + the 'Retired Hurt' dismissal type into the
  // normalized input so scoreBall's C-M6 conversion re-fires on
  // replay and the stored ballInput keeps the flag.
  const storedBallInput = (targetEvent.payload.ballInput ?? {}) as BallInput;
  const editsToGenuineDismissal =
   (updatedInput.isWicket ?? false) &&
   !!updatedInput.dismissalType &&
   updatedInput.dismissalType !== 'Retired Hurt';
  const preserveRetiredHurt =
   (storedBallInput.isRetiredHurt === true || updatedInput.isRetiredHurt === true) &&
   !editsToGenuineDismissal;

  // Wagon Wheel Phase 4: an edit that does not mention the shot
  // zone keeps the stored one (the edit UI may not expose it);
  // an explicitly supplied zone wins, validated as usual.
  // Bug hunt 4 D-LOW-1: EXCEPT when the edit turns the delivery
  // into an extra that cannot carry a zone (wide / byes / leg-byes
  // — the capture flow's eligibility rule): then the zone is
  // DROPPED, never preserved. The edit modal omits the zone for
  // those types on exactly that assumption; preserving it left a
  // zone sitting on an extra ball, ready to resurrect if the ball
  // was later converted back to a bat ball.
  const editedIsExtra =
   (updatedInput.isWide ?? false) ||
   (updatedInput.isByes ?? false) ||
   (updatedInput.isLegByes ?? false);
  // Bug Hunt 7 (2026-12-08): the same drop applies when the edit
  // turns the delivery into a DOT — capture never zones a dot
  // (TAIMUR's rule), so a stored zone must not survive onto a
  // 0-run ball through the edit path either.
  const editedIsDot =
   !editedIsExtra && (updatedInput.runsScored ?? storedBallInput.runsScored ?? 0) <= 0;
  // Bug Hunt 7: an explicit clear (the edit modal's chip
  // toggle-off) drops the zone like an extra/dot conversion does.
  const preservedZone = editedIsExtra || editedIsDot || updatedInput.clearShotZone
   ? undefined
   : normalizeShotZone(updatedInput.shotZone ?? storedBallInput.shotZone);

  // Phase 1 (Player ID): same preservation logic for the incoming
  // batter's stable id — an edit that keeps the same incoming
  // batter keeps his id (the edit UI may not supply one); an edit
  // that changes who came in drops the stored id so replay falls
  // back to the squad name lookup for the new name.
  const preservedBatsmanId =
   updatedInput.newBatsmanId ??
   ((updatedInput.newBatsmanName ?? storedBallInput.newBatsmanName) ===
   storedBallInput.newBatsmanName
    ? storedBallInput.newBatsmanId
    : undefined);

  // Same preservation for the incoming batter's hand: an edit that
  // keeps the same incoming batter keeps his recorded hand (the
  // edit UI may not supply one); an explicit hand in the edit wins.
  const preservedBatsmanHand =
   updatedInput.newBatsmanHand ??
   ((updatedInput.newBatsmanName ?? storedBallInput.newBatsmanName) ===
   storedBallInput.newBatsmanName
    ? storedBallInput.newBatsmanHand
    : undefined);

  // Bug Hunt 7 (2026-12-08): refuse an edit whose incoming batter
  // duplicates a person already involved in this innings — the
  // partner at the other end, the batter out on this ball, or a
  // batter dismissed earlier. The edit modal's free-text field
  // accepted any name and replay happily built two records for
  // one person (the OutModal path is guarded in the score client;
  // this is the same hole through history). Identity rule: a
  // name-key clash is a duplicate UNLESS both records carry
  // different stable playerIds (two same-named teammates).
  // Retired-hurt batters are not "dismissed" and stay legal.
  if (updatedInput.newBatsmanName && (updatedInput.isWicket ?? storedBallInput.isWicket)) {
   try {
    const targetIdx = this.events.indexOf(targetEvent);
    const prefix = targetIdx > 0 ? this.events.slice(0, targetIdx) : [];
    if (prefix.length > 0) {
     const scratch = EventSourcedMatchEngine.fromEvents(prefix);
     const innBefore = inningsNumber === 2 ? scratch.secondInnings : scratch.firstInnings;
     if (innBefore) {
      const newKey = playerNameKey(updatedInput.newBatsmanName);
      const newId = preservedBatsmanId;
      const isDuplicate = (rec: { name: string; playerId?: string } | undefined) => {
       if (!rec || playerNameKey(rec.name) !== newKey) return false;
       if (newId && rec.playerId && rec.playerId !== newId) return false;
       return true;
      };
      const outIdx = (updatedInput.isStrikerOut ?? storedBallInput.isStrikerOut ?? true)
       ? innBefore.strikerIdx
       : innBefore.nonStrikerIdx;
      const partnerIdx = outIdx === innBefore.strikerIdx ? innBefore.nonStrikerIdx : innBefore.strikerIdx;
      const clashes =
       isDuplicate(innBefore.players[partnerIdx]) ||
       isDuplicate(innBefore.players[outIdx]) ||
       innBefore.players.some((p) => p.isDismissed && isDuplicate(p));
      if (clashes) {
       this.snapshots.pop();
       return false;
      }
     }
    }
   } catch {
    // A prefix that cannot replay must not block the edit on its
    // own — the L6 census below still verifies the full replay.
   }
  }

  const normalizedInput: BallInput = {
   runsScored: updatedInput.runsScored,
   isWide: updatedInput.isWide ?? false,
   isNoBall: updatedInput.isNoBall ?? false,
   isByes: updatedInput.isByes ?? false,
   isLegByes: updatedInput.isLegByes ?? false,
   isWicket: updatedInput.isWicket ?? false,
   dismissalType: preserveRetiredHurt
    ? updatedInput.dismissalType ?? 'Retired Hurt'
    : updatedInput.dismissalType,
   fielderName: updatedInput.fielderName,
   newBatsmanName: updatedInput.newBatsmanName,
   newBatsmanId: preservedBatsmanId,
   newBatsmanHand: preservedBatsmanHand,
   isStrikerOut: updatedInput.isStrikerOut ?? true,
   ...(preserveRetiredHurt ? { isRetiredHurt: true } : {}),
   ...(preservedZone !== undefined ? { shotZone: preservedZone } : {}),
  };

  targetEvent.payload.ballInput = normalizedInput;
  targetEvent.payload.runsScored = normalizedInput.runsScored;
  targetEvent.payload.isWide = normalizedInput.isWide;
  targetEvent.payload.isNoBall = normalizedInput.isNoBall;
  targetEvent.payload.isByes = normalizedInput.isByes;
  targetEvent.payload.isLegByes = normalizedInput.isLegByes;
  targetEvent.payload.isWicket = normalizedInput.isWicket;
  targetEvent.payload.dismissalType = normalizedInput.dismissalType;
  targetEvent.payload.fielderName = normalizedInput.fielderName;
  targetEvent.payload.newBatsmanName = normalizedInput.newBatsmanName;
  targetEvent.payload.newBatsmanHand = normalizedInput.newBatsmanHand;
  targetEvent.payload.isStrikerOut = normalizedInput.isStrikerOut;
  if (preservedZone === undefined) delete targetEvent.payload.shotZone;
  else targetEvent.payload.shotZone = preservedZone;

  // Deterministically replay the entire match from the modified event sequence
  let replayed: EventSourcedMatchEngine;
  try {
   replayed = EventSourcedMatchEngine.fromEvents(
    EventSourcedMatchEngine.withBackfilledOpenerHands(this.events, this)
   );
  } catch {
   targetEvent.payload = originalPayload;
   this.snapshots.pop();
   return false;
  }

  // Audit fix L6 (cont.): verify replay integrity — every scored
  // ball and actionable event in the edited log must survive the
  // replay. A shortfall means the edit made a later delivery invalid
  // (e.g. an earlier wicket changed who may bat/bowl) and replay
  // dropped it silently; refuse the edit and restore the log.
  const replayedCounts = countEventsByType(replayed.events);
  replayedCounts.delete('INNINGS_STARTED');
  let replayDiverged = replayedCounts.size !== expectedCounts.size;
  if (!replayDiverged) {
   for (const [type, count] of expectedCounts) {
    if (replayedCounts.get(type) !== count) {
     replayDiverged = true;
     break;
    }
   }
  }
  if (
   replayDiverged &&
   !EventSourcedMatchEngine.censusOnlyReopenedTerminal(
    expectedCounts,
    replayedCounts,
    replayed,
   )
  ) {
   targetEvent.payload = originalPayload;
   this.snapshots.pop();
   return false;
  }
  if (replayDiverged) {
   // A2: the edit un-completes the match — prune the stored
   // terminal event so the log matches the reopened state.
   const tIdx = this.events.findIndex((e) => e.type === 'MATCH_COMPLETED');
   if (tIdx !== -1) this.events.splice(tIdx, 1);
  }

  // Bug hunt 2026-11-26 C-M4: the replay recomputed every ball's
  // derived payload fields authoritatively, but the stored log
  // keeps the pre-edit values on the edited ball (totalRunsGained,
  // isLegalBall, score, over/ball numbers, facer/bowler stamps) —
  // and the live snapshot's over summaries read exactly those
  // fields, so an edited over kept displaying the old figures.
  // Copy the derived fields back per innings/index. Identity
  // fields (eventId, version, timestamp, ballInput) never change.
  // (The same heal runs in undoLastAction's replay fallback.)
  const DERIVED_FIELDS = [
   'overNumber', 'ballNumber', 'totalRunsGained', 'isLegalBall',
   'score', 'wickets', 'overs', 'striker', 'bowler', 'dismissedBatter',
   'strikerPlayerId', 'bowlerPlayerId', 'dismissedPlayerId',
  ] as const;
  for (const n of [1, 2] as const) {
   const storedBalls = this.events.filter(
    (e) => e.type === 'BALL_SCORED' && ((e.payload.inningsNumber ?? 1) === n)
   );
   const freshBalls = replayed.events.filter(
    (e) => e.type === 'BALL_SCORED' && ((e.payload.inningsNumber ?? 1) === n)
   );
   if (storedBalls.length !== freshBalls.length) continue;
   storedBalls.forEach((ev, i) => {
    const fp = freshBalls[i].payload as Record<string, unknown>;
    const tp = ev.payload as Record<string, unknown>;
    for (const k of DERIVED_FIELDS) {
     if (fp[k] === undefined) delete tp[k];
     else tp[k] = fp[k];
    }
   });
  }

  this.firstInnings = replayed.firstInnings;
  this.secondInnings = replayed.secondInnings;
  this.currentInningsNumber = replayed.currentInningsNumber;
  this.targetScore = replayed.targetScore;
  this.status = replayed.status;
  this.totalOvers = replayed.totalOvers;
  this.advancedSettings = replayed.advancedSettings;
  this.snapshots = replayed.snapshots;
  this.updatedAt = new Date().toISOString();

  if (this.isMatchCompleted) {
   const outcome = this.calculateResult();
   this.toScorecard(outcome.winner, outcome.resultText, outcome.loser, outcome.resultType);
  }

  this.emitEvent('BALL_EDITED', {
   inningsNumber,
   ballIndex,
   updatedInput: normalizedInput,
   // Bug hunt 5 D5-3: the ball's pre-edit payload (the deep copy
   // captured before the mutation above, also used by the failure
   // paths), so undo() can revert this edit — see
   // undoHistoricalEdit.
   previousPayload: originalPayload,
  });

  return true;
 }
}

export {
  type MatchEngineMetadata,
  getEngineMetadata,
  getEngineVersion,
  getEngineVersionDisplay,
  getEngineNavigationLabel,
  setEngineMetadata,
  resetEngineMetadata,
  isValidEngineVersion,
};

