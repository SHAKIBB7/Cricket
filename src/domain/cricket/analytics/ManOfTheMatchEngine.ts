/**
 * Universal AI Man of the Match Engine
 * 
 * Dynamic, Explainable, Context-Aware, and Length-Adaptive.
 * Supports any configured match length: 5, 6, 10, 15, 20, 25, 50 overs, etc.
 * Never hard-codes 20-over assumptions.
 */

import { Player, Bowler, InningsData, MatchScorecard, DismissalType, DomainEvent, FallOfWicket } from '../types';
import { strikeRate, economyRate, cleanPlayerName, playerNameKey, teamNameKey, splitFielderCredit, isMatchNoResult, isMatchTie } from '../formatters';
import { isRetiredHurt } from '../battingCard';
import { DotBallAnalytics } from './DotBallAnalytics';

/**
 * Universal MOTM Engine Configuration
 * Fully documented, configurable constants governing performance scoring,
 * benchmarks, multi-discipline allocations, and match context rules.
 */
export const MOTM_CONFIG = {
  BENCHMARKS: {
    THEORETICAL_PAR_BASE_RPO: 5.0,
    THEORETICAL_PAR_SCALE: 22.0,
    THEORETICAL_PAR_OFFSET: 1.8,
    RUNS_SCALE_FACTOR: 15.0,
    MIN_BENCHMARK_RUNS: 16,
    MAX_BENCHMARK_RUNS: 100,
    WICKETS_SCALE_FACTOR: 0.65,
    WICKETS_BASE_OFFSET: 0.5,
    MIN_BENCHMARK_WICKETS: 1.8,
    MAX_BENCHMARK_WICKETS: 4.2,
  },
  BATTING: {
    VOLUME_WEIGHT: 35,
    VOLUME_SURPLUS_FACTOR: 22,
    TEAM_SHARE_FACTOR: 45,
    MAX_TEAM_SHARE_POINTS: 25,
    PAR_EFFICIENCY_BASE: 12,
    // MoM fix round 2 (audit 2, F7): the efficiency cap rises 25 -> 35
    // because the continuous sample ramp (balls/8) now does the
    // bounding for short innings — with the old cap, a 20-off-2 cameo
    // and a 20-off-6 innings both slammed into 25 and the ramp then
    // REVERSED their order (more balls = more points for the same
    // runs). Sustained innings are unaffected (they sit far below
    // either cap); only extreme-SR cameos reach the new headroom.
    MAX_EFFICIENCY_POINTS: 35,
    MIN_BALLS_FOR_SR: 3,
    MAX_BOUNDARY_BONUS: 10,
    NOT_OUT_ANCHOR_BONUS: 6,
    FINISHER_CHASE_BONUS: 15,
    CRISIS_RECOVERY_BONUS: 12,
  },
  BOWLING: {
    // MoM fix round 2 (audit 2, F2): the bowling scale saturated far
    // earlier than the batting scale — "3 wickets + tidy" already
    // capped the impact at 100 (wicket points 55 + uncapped surplus
    // 9/wicket, economy up to 35, quality bonus uncapped), so a
    // regulation member of a successful attack out-scored standout
    // innings and equivalent batting excellence could not compete.
    // Recalibrated: the wicket component grows more slowly and is
    // capped as a whole, the economy curve pays less for ordinary
    // par-beating spells but keeps a convex tail for genuinely elite
    // economy (a spell 35%+ below par — the spells TAIMUR'S RULE
    // exists to credit), the quality bonus is capped, and the
    // low-scoring bonus is trimmed. Targets: 3 wkts + tidy in a
    // 10-over game ~= 80-85 impact; 4-5 wkts + tidy ~= 95-100;
    // 2 wkts at par economy in a short game <= ~65.
    WICKET_VOLUME_MAX: 58,
    WICKET_RATIO_MULTIPLIER: 40,
    WICKET_SURPLUS_BONUS: 5,
    WICKET_POINTS_MAX: 68,
    ECONOMY_PAR_BASE: 10,
    ECONOMY_MAX_POINTS: 30,
    ECONOMY_DIFF_FACTOR: 2.2,
    ECONOMY_DIFF_TAIL_START: 3,
    ECONOMY_DIFF_TAIL_FACTOR: 2.0,
    MIN_BALLS_FOR_ECONOMY: 6,
    RUN_RESTRICTION_MAX_BONUS: 18,
    RUN_RESTRICTION_DIFF_FACTOR: 3.5,
    MAX_DOT_BONUS: 8,
    MAIDEN_BONUS: 12,
    QUALITY_BONUS_MAX: 8,
    LOW_SCORING_BONUS: 8,
  },
  FIELDING: {
    CATCH_POINTS: 25,
    RUN_OUT_POINTS: 30,
    STUMPING_POINTS: 25,
    MAX_FIELDING_SCORE: 100,
  },
  WEIGHTS: {
    // MoM fix 2026-12-07 (audit D2): fielding was structurally
    // worthless at 0.05 (3 catches ≈ +1.8 final points over a
    // passenger). Raised to 0.12, taken from the primary weight, so
    // an elite fielding game is worth ~9 final points — visible, but
    // still unable to beat a real batting/bowling hero.
    SPECIALIST_PRIMARY: 0.68,
    SPECIALIST_PRESSURE: 0.10,
    SPECIALIST_RESULT: 0.10,
    SPECIALIST_FIELDING: 0.12,
    ALL_ROUNDER_PRIMARY_BASE: 0.70,
    ALL_ROUNDER_SECONDARY_MIN: 0.12,
    ALL_ROUNDER_SECONDARY_MAX: 0.25,
    // MoM fix round 2 (audit 2, F1): a candidate with NO meaningful
    // batting or bowling but real fielding previously fell through
    // to the all-rounder branch, which parked 0.70 of phantom weight
    // on a zero batting score and shrank fielding to 0.109 — a
    // perfect fielding game (raw 100) was worth 22.7 final points,
    // less than a regulation spell. Fielding-led candidates now get
    // a dedicated split: raw 100 on the winning side lands at ~51
    // (fielding 38 + pressure 5 + result 8), 3 catches + a run out
    // clear 40, and a strong fielding game in a weak match podiums.
    // Players who bat or bowl meaningfully keep the 0.12 specialist
    // fielding weight above — this branch is only for fielding-led
    // candidates.
    FIELDING_LED_FIELDING: 0.38,
    FIELDING_LED_DISCIPLINE: 0.21,
    // Wicketkeeper split (the previously dead 0.15 branch, audit 2
    // F1b): reachable now that weight dispatch follows the role
    // label / meaningful-participation flags instead of raw
    // has-batted/has-bowled flags.
    KEEPER_PRIMARY: 0.65,
    KEEPER_FIELDING: 0.15,
    // MoM fix round 2 (audit 2, F4): the all-rounder weights are no
    // longer decided by a "balanced" band with a cliff (crossing
    // secondary >= 25 collapsed the primary weight and a first
    // wicket could LOWER the final score). The split is a continuous
    // function of the secondary discipline's share of the two
    // impacts: dominant = BASE - SLOPE * share, secondary =
    // FLOOR + SLOPE * share, so improving either discipline can
    // never re-base the other one's weight discontinuously.
    AR_DOMINANT_SHARE_SLOPE: 0.25,
    AR_SECONDARY_FLOOR: 0.08,
    AR_SECONDARY_SHARE_SLOPE: 0.55,
  },
  RESULT: {
    WINNER_BASE: 80,
    WINNER_SHARE_BONUS: 15,
    WINNER_BOWLING_BONUS: 15,
    TIE_NEUTRAL: 55,
    LOSER_BASE: 25,
    LONE_WARRIOR_HEROIC_SHARE: 0.50,
    LONE_WARRIOR_HEROIC_BONUS: 45,
    LONE_WARRIOR_SOLID_SHARE: 0.35,
    LONE_WARRIOR_SOLID_BONUS: 15,
    LOSER_MAX: 70,
  },
  CONTEXT_MODIFIER: {
    MIN: 0.90,
    MAX: 1.10,
    SOLO_WARRIOR_BOOST: 0.05,
    DUAL_THREAT_BOOST: 0.07,
    MATCH_WINNER_BOOST: 0.04,
    LOW_SCORING_BOOST: 0.04,
  },
};

export type PlayerRole = 'Batsman' | 'Bowler' | 'All-rounder' | 'Wicketkeeper';

export interface MotmBreakdown {
  battingImpact: number;
  bowlingImpact: number;
  fieldingImpact: number;
  pressureImpact: number;
  resultImpact: number;
}

export interface MotmWeights {
  batting: number;
  bowling: number;
  fielding: number;
  pressure: number;
  result: number;
}

export interface UniversalMotmCandidate {
  playerId: string;
  playerName: string;
  team: string;
  role: PlayerRole;
  finalScore: number;
  baseScore: number;
  contextModifier: number;
  confidence: number;
  breakdown: MotmBreakdown;
  weights: MotmWeights;
  stats: {
    runs: number;
    balls: number;
    fours: number;
    sixes: number;
    strikeRate: number;
    wickets: number;
    bowlingRuns: number;
    ballsBowled: number;
    economy: number;
    maidens: number;
    dotBalls: number;
    catches: number;
    runOuts: number;
    stumpings: number;
  };
  details: {
    teamRunsShare: number;
    strikeRateDiff: number;
    economyDiff: number;
    isFinisherNotOut: boolean;
    crisisRecovery: boolean;
    deathOversImpact: boolean;
    powerplayImpact: boolean;
  };
  rawEvidence: string[];
}

export interface UniversalMotmResult {
  manOfTheMatch: {
    playerId: string;
    playerName: string;
    team: string;
    role: PlayerRole;
    finalScore: number;
    confidence: number;
  };
  breakdown: MotmBreakdown;
  runnerUp?: {
    playerId: string;
    playerName: string;
    team: string;
    role: PlayerRole;
    finalScore: number;
  };
  reason: string;
  allCandidates: UniversalMotmCandidate[];
  matchMetadata: {
    actualOvers: number;
    isReduced: boolean;
    parRunRate: number;
    totalRuns: number;
    totalWickets: number;
    resultText: string;
    winner?: string;
  };
}

export interface PlayerImpactScore {
  name: string;
  battingPoints: number;
  bowlingPoints: number;
  totalPoints: number;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  wickets: number;
  bowlingRuns: number;
  ballsBowled: number;
  role: PlayerRole;
  // Extended universal properties
  playerId?: string;
  team?: string;
  finalScore?: number;
  confidence?: number;
  breakdown?: MotmBreakdown;
  runnerUp?: {
    playerId: string;
    playerName: string;
    team: string;
    role?: PlayerRole;
    finalScore: number;
  };
  reason?: string;
  manOfTheMatch?: {
    playerId: string;
    playerName: string;
    team: string;
    role: PlayerRole;
    finalScore: number;
    confidence: number;
  };
  allCandidates?: UniversalMotmCandidate[];
  matchHash?: string;
}

export interface MotmOptions {
  totalOvers?: number;
  actualAvailableOvers?: number;
  isReducedMatch?: boolean;
  dlsTarget?: number;
  targetScore?: number;
  winner?: string;
  loser?: string;
  result?: string;
  ballsRemaining?: number;
  events?: DomainEvent[];
  superOver?: {
    innings1?: InningsData;
    innings2?: InningsData;
    winner?: string;
  };
  match?: MatchScorecard;
}

export interface MatchBenchmarks {
  actualOvers: number;
  parRunRate: number;
  parStrikeRate: number;
  benchmarkRuns: number;
  benchmarkWickets: number;
  bowlerQuota: number;
  powerplayBalls: number;
  middleBalls: number;
  deathBalls: number;
  isLowScoringMatch: boolean;
}

export class ManOfTheMatchEngine {
  /**
   * Legacy method for backward compatibility
   */
  static calculateBattingPoints(player: Player): number {
    const runs = player.runs || 0;
    const balls = player.balls || 0;
    const fours = player.fours || 0;
    const sixes = player.sixes || 0;

    let pts = runs + fours * 1 + sixes * 2;
    const sr = strikeRate(runs, balls);

    if (runs >= 30 && sr >= 150) {
      pts += 10;
    }
    if (runs >= 50) {
      pts += 20;
    }
    return pts;
  }

  /**
   * Legacy method for backward compatibility
   */
  static calculateBowlingPoints(bowler: Bowler): number {
    const wickets = bowler.wickets || 0;
    const maidens = bowler.maidens || 0;
    const runs = bowler.runs || 0;
    const ballsBowled = bowler.ballsBowled || 0;

    let pts = wickets * 25 + maidens * 15;
    const er = economyRate(runs, ballsBowled);

    if (wickets >= 3) {
      pts += 20;
    }
    if (ballsBowled >= 12 && er <= 6.0) {
      pts += 15;
    }
    return pts;
  }

  /**
   * Determine dynamic match phases based on innings delivery percentage.
   * Powerplay: 0% - 30%
   * Middle: 30% - 75%
   * Death: 75% - 100%
   */
  static getMatchPhase(ballNumber: number, actualOvers: number): 'Powerplay' | 'Middle' | 'Death' {
    const totalBalls = Math.max(6, actualOvers * 6);
    const progress = Math.min(1.0, Math.max(0, ballNumber / totalBalls));

    if (progress <= 0.30) return 'Powerplay';
    if (progress <= 0.75) return 'Middle';
    return 'Death';
  }

  /**
   * Dynamically calculate format-aware and pitch-aware statistical benchmarks.
   */
  static getBenchmarks(
    actualOvers: number,
    totalRunsInMatch: number = 0,
    totalBallsInMatch: number = 0
  ): MatchBenchmarks {
    const overs = Math.max(1, actualOvers);
    const totalBalls = overs * 6;

    // Theoretical par run rate adapts smoothly to match length
    const theoreticalParRpo = 5.0 + 22.0 / (Math.sqrt(overs) + 1.8);

    let parRunRate = theoreticalParRpo;
    let isLowScoringMatch = false;

    if (totalBallsInMatch >= 12 && totalRunsInMatch > 0) {
      const matchRpo = (totalRunsInMatch / totalBallsInMatch) * 6;
      // Detect low-scoring condition (e.g. pitch minefield where run rate is <= 70% of theoretical par)
      if (matchRpo <= theoreticalParRpo * 0.75) {
        isLowScoringMatch = true;
      }
      // Blend 55% theoretical par with 45% actual pitch conditions
      parRunRate = Math.max(4.5, Math.min(14.0, 0.55 * theoreticalParRpo + 0.45 * matchRpo));
    }

    const parStrikeRate = (parRunRate / 6.0) * 100;

    // Expected top individual score benchmark scales with sqrt(overs)
    const benchmarkRuns = Math.max(16, Math.min(100, Math.round(15.0 * Math.sqrt(overs))));

    // Benchmark wickets: in limited-overs cricket, 2 wickets (5-10 overs) or 3-3.5 wickets (20 overs) is match-winning
    const benchmarkWickets = Math.max(1.8, Math.min(4.2, Number((0.65 * Math.sqrt(overs) + 0.5).toFixed(2))));

    // Max overs quota per bowler
    const bowlerQuota = Math.max(1, Math.round(overs / 5));

    const powerplayBalls = Math.round(totalBalls * 0.30);
    const middleBalls = Math.round(totalBalls * 0.75);
    const deathBalls = totalBalls;

    return {
      actualOvers: overs,
      parRunRate,
      parStrikeRate,
      benchmarkRuns,
      benchmarkWickets,
      bowlerQuota,
      powerplayBalls,
      middleBalls,
      deathBalls,
      isLowScoringMatch,
    };
  }

  /**
   * Primary evaluation entry point for a match
   */
  static evaluateMatch(
    matchOrInnings1: MatchScorecard | InningsData | undefined,
    secondInningsOrOptions?: InningsData | MotmOptions,
    maybeOptions?: MotmOptions
  ): UniversalMotmResult | null {
    let firstInnings: InningsData | undefined;
    let secondInnings: InningsData | undefined;
    let options: MotmOptions = {};

    // Detect parameter configuration
    if (matchOrInnings1 && 'firstInnings' in matchOrInnings1) {
      // Called with (match, options)
      const match = matchOrInnings1 as MatchScorecard;
      firstInnings = match.firstInnings;
      secondInnings = match.secondInnings;
      options = {
        totalOvers: match.totalOvers,
        winner: match.winner,
        loser: match.loser,
        result: match.result,
        targetScore: match.targetScore,
        ballsRemaining: match.ballsRemaining,
        match,
        ...(secondInningsOrOptions as MotmOptions),
      };
    } else {
      // Called with (firstInnings, secondInnings, options)
      firstInnings = matchOrInnings1 as InningsData | undefined;
      if (secondInningsOrOptions && 'totalRuns' in secondInningsOrOptions) {
        secondInnings = secondInningsOrOptions as InningsData;
        options = maybeOptions || {};
      } else {
        options = (secondInningsOrOptions as MotmOptions) || {};
      }
    }

    if (!firstInnings && !secondInnings) return null;

    // MoM fix round 2 (audit 2, F6): normalise the super-over
    // winner into options for every caller. Yesterday's D4 fix only
    // fired for callers that pass superOver.winner explicitly; the
    // match-end finalisation path resolves from the scorecard alone,
    // where the winner lives in match.superOverResult or only in
    // the result text ("Match Tied (Alpha won the Super Over)") —
    // and the same match then crowned a different player at match
    // end than the Summary/Center surfaces showed later. Deriving
    // it here (structured field first, result text second) makes
    // every resolution path agree.
    const derivedSuperOverWinner = this.deriveSuperOverWinner(options);
    if (derivedSuperOverWinner && !options.superOver?.winner) {
      options = {
        ...options,
        superOver: { ...options.superOver, winner: derivedSuperOverWinner },
      };
    }

    // Reject abandoned, no-result, or incomplete matches immediately
    if (options.match) {
      const isAbandonedOrNoResult =
        options.match.status === 'ABANDONED' ||
        options.match.resultType === 'NO_RESULT' ||
        options.match.result === 'Match Abandoned' ||
        options.match.result === 'No Result' ||
        isMatchNoResult(options.match);

      if (isAbandonedOrNoResult || options.match.status === 'ONGOING') {
        return null;
      }
    }

    // Resolve actual match length without hard-coded assumptions, supporting DLS revisions
    const inferredOvers = this.inferMatchOvers(firstInnings, secondInnings);
    const dlsRevisedOvers = options.match?.advancedSettings?.dlsRevisedOvers ?? options.match?.dlsRevisedOvers;
    const actualOvers = Math.max(
      1,
      dlsRevisedOvers ??
      options.actualAvailableOvers ??
      options.totalOvers ??
      options.match?.totalOvers ??
      inferredOvers
    );

    const isReduced = Boolean(
      options.match?.advancedSettings?.dlsApplied ||
      options.match?.dlsApplied ||
      options.isReducedMatch ||
      (options.actualAvailableOvers && options.actualAvailableOvers < (options.totalOvers || actualOvers)) ||
      (dlsRevisedOvers && options.totalOvers && dlsRevisedOvers < options.totalOvers)
    );

    // Collect all innings to aggregate stats seamlessly across single, 2-innings, super-over, or multi-innings matches
    const allInningsList: InningsData[] = [];
    const addInnings = (inn?: InningsData, force = false) => {
      if (!inn) return;
      // Super-over innings are a SEPARATE match's innings 1/2 — their
      // (inningsNumber, team) keys collide with the main innings, so the
      // dedupe below would silently drop them. Callers pass force=true
      // for innings they know are distinct (F9-α).
      if (!force) {
        const alreadyExists = allInningsList.some(
          (existing) =>
            existing === inn ||
            (existing.inningsNumber === inn.inningsNumber && existing.team?.toLowerCase() === inn.team?.toLowerCase())
        );
        if (alreadyExists) return;
      }
      allInningsList.push(inn);
    };
    addInnings(firstInnings);
    addInnings(secondInnings);
    // F9-α: a super over is a SEPARATE match — its positional player ids
    // (p_1_1 = whoever opened THAT match) and its innings numbers (1/2)
    // are foreign to this match and actively corrupt identity merging:
    // by-id merging would credit one player's super-over runs to a
    // different player who held the same slot id in the main match, and
    // the same-innings duplicate guard would split the rest. Normalise
    // COPIES: renumber as innings 3/4 and drop the foreign ids so
    // super-over performances merge by (team, name) — the only identity
    // the two matches share.
    const normalizeSuperOverInnings = (inn: InningsData | undefined, num: number) =>
      inn
        ? {
            ...inn,
            inningsNumber: num,
            players: (inn.players || []).map((pl) => ({ ...pl, id: '' })),
            bowlers: (inn.bowlers || []).map((bw) => ({ ...bw, id: '' })),
          }
        : undefined;
    addInnings(normalizeSuperOverInnings(options.superOver?.innings1, 3), true);
    addInnings(normalizeSuperOverInnings(options.superOver?.innings2, 4), true);
    const extraInnings = options.match?.innings;
    if (Array.isArray(extraInnings)) {
      for (const inn of extraInnings) {
        addInnings(inn);
      }
    }

    // Total runs and balls in match for pitch adaptation
    const totalRunsInMatch = allInningsList.reduce((acc, inn) => acc + (inn.totalRuns || 0), 0);
    const totalBallsInMatch = allInningsList.reduce((acc, inn) => acc + (inn.totalBalls || 0), 0);
    const totalWicketsInMatch = allInningsList.reduce((acc, inn) => acc + (inn.totalWickets || 0), 0);

    // If no action has occurred, do not invent artificial awards
    if (totalBallsInMatch === 0 && totalRunsInMatch === 0 && totalWicketsInMatch === 0) {
      return null;
    }

    // Bug Hunt 7 (2026-12-08): benchmarks (par) describe the MAIN
    // match. The super-over innings in allInningsList (renumbered
    // 3/4) score at exhibition rates (~13+ RPO); folding them into
    // the par blend inflated par (a 90/90 tie: 9.24 -> 9.48) and
    // loosened TAIMUR'S RULE economy gate in exactly the tied,
    // low-scoring matches where super overs happen. (D8's ruling
    // stands: SO runs still count in the teamShare denominator —
    // that is a different channel, computed per candidate.)
    const benchmarkInnings = allInningsList.filter((inn) => (inn.inningsNumber ?? 1) <= 2);
    const benchmarks = this.getBenchmarks(
      actualOvers,
      benchmarkInnings.reduce((acc, inn) => acc + (inn.totalRuns || 0), 0),
      benchmarkInnings.reduce((acc, inn) => acc + (inn.totalBalls || 0), 0)
    );

    // Extract fielding events across the match. The options MUST be
    // forwarded: without them, extractFieldingRecords' third source
    // (domain events, keyed by dismissedPlayerId ?? name) never
    // receives events through this public API and event-sourced
    // fielding credit silently never lands.
    const fieldingRecords = this.extractFieldingRecords(...allInningsList, options);
    const hasFieldingData = fieldingRecords.totalEvents > 0;

    // Collate all participating players across all innings with strict team separation
    interface CandidateEntry {
      id: string;
      /** F9-β4: stable saved-team identity when any record carries
       *  one. Keying prefers it over the positional id and the name,
       *  so two same-named players on a team are never conflated and
       *  a renamed player keeps one candidate. */
      stableId?: string;
      name: string;
      team: string;
      player?: Player;
      bowler?: Bowler;
      inningsNumber: number;
      inningsBatted: Set<number>;
    }
    const candidateList: CandidateEntry[] = [];

    const findCandidate = (
      team: string,
      stableId?: string,
      id?: string,
      name?: string
    ): CandidateEntry | undefined => {
      // Bug Hunt 7 (2026-12-08): the team half of the identity is
      // folded with teamNameKey, not a bare lowercase — a team
      // string variant ("Hungry XI" vs "Hungry  XI" across a main
      // match and its linked super over) used to split one player
      // into two candidates with halved stats.
      const teamLower = teamNameKey(team || '');
      const nameLower = playerNameKey(name || '');
      if (stableId) {
        const byStable = candidateList.find(
          (c) => teamNameKey(c.team) === teamLower && c.stableId === stableId
        );
        if (byStable) return byStable;
      }
      if (id) {
        const byId = candidateList.find((c) => teamNameKey(c.team) === teamLower && c.id === id);
        if (byId) return byId;
      }
      if (nameLower) {
        const byName = candidateList.find((c) => {
          if (teamNameKey(c.team) !== teamLower || playerNameKey(c.name) !== nameLower) return false;
          // F9-β4: a name match must never merge two DIFFERENT stable
          // identities — same-named teammates are distinct people.
          if (stableId && c.stableId && c.stableId !== stableId) return false;
          return true;
        });
        if (byName) return byName;
      }
      return undefined;
    };

    for (let i = 0; i < allInningsList.length; i++) {
      const inn = allInningsList[i];
      const innNum = inn.inningsNumber || (i + 1);

      // Batters
      for (const p of inn.players || []) {
        const cName = cleanPlayerName(p.name);
        if (!cName) continue;
        const pTeam = inn.team;
        let existing = findCandidate(pTeam, p.playerId, p.id, cName);

        // If a candidate with the same name already batted in this specific innings,
        // and p has a different ID, do not conflate two distinct batters on the same team!
        if (existing && existing.inningsBatted.has(innNum) && p.id && existing.id !== p.id) {
          existing = undefined;
        }

        if (existing) {
          existing.player = this.mergePlayerBatting(existing.player, p);
          if (p.id && (!existing.id || existing.id.startsWith('p_'))) existing.id = p.id;
          if (!existing.stableId && p.playerId) existing.stableId = p.playerId;
          existing.inningsBatted.add(innNum);
        } else {
          candidateList.push({
            id: p.id || `p_${pTeam.toLowerCase()}_${playerNameKey(cName)}`,
            stableId: p.playerId,
            name: cName,
            team: pTeam,
            player: { ...p },
            inningsNumber: innNum,
            inningsBatted: new Set([innNum]),
          });
        }
      }

      // Bowlers
      for (const b of inn.bowlers || []) {
        const cName = cleanPlayerName(b.name);
        if (!cName) continue;
        const bTeam = inn.bowlingTeam;
        const existing = findCandidate(bTeam, b.playerId, b.id, cName);

        if (existing) {
          existing.bowler = this.mergePlayerBowling(existing.bowler, b);
          if (b.id && (!existing.id || existing.id.startsWith('b_'))) existing.id = b.id;
          if (!existing.stableId && b.playerId) existing.stableId = b.playerId;
        } else {
          candidateList.push({
            id: b.id || `b_${bTeam.toLowerCase()}_${playerNameKey(cName)}`,
            stableId: b.playerId,
            name: cName,
            team: bTeam,
            bowler: { ...b },
            inningsNumber: innNum,
            inningsBatted: new Set(),
          });
        }
      }
    }

    // Also include fielders who may not have batted or bowled yet took catches/runouts
    fieldingRecords.playerMap.forEach((fData) => {
      const existing = findCandidate(fData.team, undefined, undefined, fData.name);
      if (!existing) {
        candidateList.push({
          id: `f_${fData.team.toLowerCase()}_${playerNameKey(fData.name)}`,
          name: fData.name,
          team: fData.team,
          inningsNumber: 1,
          inningsBatted: new Set(),
        });
      }
    });

    if (candidateList.length === 0) return null;

    // Resolve match outcome
    // Bug Hunt 7 (2026-12-08): the super-over winner normalised
    // above must feed EVERY winner channel — result impact already
    // derived it separately, but pressure (+15 defending bonus) and
    // the context modifier read this `winner`, so an SO-winning
    // team's players silently lost both when the winner existed
    // only in the result text / superOverResult.
    const winner = options.winner || options.match?.winner || options.superOver?.winner;
    const loser = options.loser || options.match?.loser;
    const resultText = options.result || options.match?.result || 'Match Completed';

    // Evaluate each candidate
    const evaluatedCandidates: UniversalMotmCandidate[] = [];

    for (const item of candidateList) {
      const fieldingLookupKey = `${teamNameKey(item.team)}:${playerNameKey(item.name)}`;
      const candidate = this.evaluateCandidate({
        item,
        firstInnings,
        secondInnings,
        benchmarks,
        // Audit fix C1: the old second fallback (bare lowercased name)
        // could never hit — playerMap keys are always `team:name`.
        fieldingData: fieldingRecords.playerMap.get(fieldingLookupKey),
        hasFieldingDataAcrossMatch: hasFieldingData,
        winner,
        loser,
        options,
      });

      if (candidate.finalScore > 0 || candidate.stats.runs > 0 || candidate.stats.wickets > 0 || candidate.stats.catches > 0) {
        evaluatedCandidates.push(candidate);
      }
    }

    if (evaluatedCandidates.length === 0) return null;

    // Sort by final score descending with multi-tier tie-breakers
    evaluatedCandidates.sort((a, b) => this.compareCandidates(a, b));

    const topCandidate = evaluatedCandidates[0];
    const runnerUpCandidate = evaluatedCandidates.length > 1 ? evaluatedCandidates[1] : undefined;

    // Calculate dynamic confidence score
    const scoreGap = runnerUpCandidate ? topCandidate.finalScore - runnerUpCandidate.finalScore : 15;
    const hasBallLogs = Boolean(firstInnings?.thisOverLog?.length || secondInnings?.thisOverLog?.length);
    const confidence = this.calculateConfidenceScore({
      scoreGap,
      actualOvers,
      hasFieldingData,
      hasBallLogs,
      winner: topCandidate,
      runnerUp: runnerUpCandidate,
    });
    topCandidate.confidence = confidence;

    // Audit fix C1: runners-up previously kept a hardcoded 0.9 from
    // evaluateCandidate. Give every other candidate a real confidence
    // from the SAME formula, with the gap measured against the winner.
    for (const candidate of evaluatedCandidates.slice(1)) {
      candidate.confidence = this.calculateConfidenceScore({
        scoreGap: topCandidate.finalScore - candidate.finalScore,
        actualOvers,
        hasFieldingData,
        hasBallLogs,
        winner: topCandidate,
        runnerUp: candidate,
      });
    }

    // Generate evidence-based AI reasoning
    const reason = this.generateAiReason(topCandidate, runnerUpCandidate, benchmarks, winner, resultText, options);

    return {
      manOfTheMatch: {
        playerId: topCandidate.playerId,
        playerName: topCandidate.playerName,
        team: topCandidate.team,
        role: topCandidate.role,
        finalScore: topCandidate.finalScore,
        confidence,
      },
      breakdown: topCandidate.breakdown,
      runnerUp: runnerUpCandidate
        ? {
            playerId: runnerUpCandidate.playerId,
            playerName: runnerUpCandidate.playerName,
            team: runnerUpCandidate.team,
            role: runnerUpCandidate.role,
            finalScore: runnerUpCandidate.finalScore,
          }
        : undefined,
      reason,
      allCandidates: evaluatedCandidates,
      matchMetadata: {
        actualOvers,
        isReduced,
        parRunRate: Number(benchmarks.parRunRate.toFixed(2)),
        totalRuns: totalRunsInMatch,
        totalWickets: totalWicketsInMatch,
        resultText,
        winner,
      },
    };
  }

  /**
   * Backward-compatible entry point returning PlayerImpactScore with all legacy and new properties
   */
  static calculateForMatch(
    firstInnings?: InningsData,
    secondInnings?: InningsData,
    options?: MotmOptions
  ): PlayerImpactScore | null {
    const result = this.evaluateMatch(firstInnings, secondInnings, options);
    if (!result) return null;

    const top = result.allCandidates[0];
    if (!top) return null;

    return {
      name: top.playerName,
      role: top.role,
      battingPoints: Math.round(top.breakdown.battingImpact),
      bowlingPoints: Math.round(top.breakdown.bowlingImpact),
      totalPoints: Number(top.finalScore.toFixed(1)),
      runs: top.stats.runs,
      balls: top.stats.balls,
      fours: top.stats.fours,
      sixes: top.stats.sixes,
      wickets: top.stats.wickets,
      bowlingRuns: top.stats.bowlingRuns,
      ballsBowled: top.stats.ballsBowled,
      playerId: top.playerId,
      team: top.team,
      finalScore: top.finalScore,
      confidence: top.confidence,
      breakdown: top.breakdown,
      runnerUp: result.runnerUp,
      reason: result.reason,
      manOfTheMatch: result.manOfTheMatch,
      allCandidates: result.allCandidates,
    };
  }

  /**
   * Authoritative Single Source of Truth for Man of the Match resolution.
   * Ensures Match End screen, Match Summary, and PDF scorecard all consume
   * the exact same finalized result without independent drift or conflicting calculations.
   * 
   * If the match scorecard already has finalized momStats and recalculation is not forced,
   * returns the cached result. Otherwise derives it using full match context and synchronizes
   * scorecard.mom and scorecard.momStats.
   */
  static resolveForMatch(
    match: MatchScorecard | null | undefined,
    options?: {
      forceRecalculate?: boolean;
      /** F9-α: innings of the linked super-over match (scorecard stores
       * only superOverMatchId + result text). When provided, the award
       * is recomputed including super-over performances. */
      superOver?: {
        innings1?: InningsData;
        innings2?: InningsData;
        winner?: string;
      };
    }
  ): PlayerImpactScore | null {
    if (!match) return null;

    // 1. If match is abandoned, no-result, or cancelled, clear any stale award and return null
    const isAbandonedOrNoResult =
      match.status === 'ABANDONED' ||
      match.resultType === 'NO_RESULT' ||
      match.result === 'Match Abandoned' ||
      match.result === 'No Result' ||
      isMatchNoResult(match);

    if (isAbandonedOrNoResult) {
      match.mom = undefined;
      match.momStats = undefined;
      return null;
    }

    // 2. If match is incomplete (PENDING, ONGOING, IN_PROGRESS, etc.), do not prematurely award MOTM
    if (match.status !== 'COMPLETED') {
      match.mom = undefined;
      match.momStats = undefined;
      return null;
    }

    // 3. If already finalized on scorecard and recalculation is not explicitly forced,
    // verify consistency with scorecard data before returning cached stats
    if (!options?.forceRecalculate && !options?.superOver && match.momStats && match.mom) {
      if (this.isScorecardConsistentWithMom(match)) {
        const ms = match.momStats;
        return {
          name: ms.name,
          role: ms.role || (ms.balls > 0 && ms.ballsBowled > 0 ? 'All-rounder' : ms.ballsBowled > 0 ? 'Bowler' : 'Batsman'),
          battingPoints: ms.breakdown?.battingImpact ?? ms.runs,
          bowlingPoints: ms.breakdown?.bowlingImpact ?? (ms.wickets * 25),
          totalPoints: ms.finalScore !== undefined ? Number(ms.finalScore.toFixed(1)) : Number((ms.points || 0).toFixed(1)),
          runs: ms.runs,
          balls: ms.balls,
          fours: ms.fours,
          sixes: ms.sixes,
          wickets: ms.wickets,
          bowlingRuns: ms.bowlingRuns,
          ballsBowled: ms.ballsBowled,
          playerId: ms.playerId,
          team: ms.team,
          finalScore: ms.finalScore,
          confidence: ms.confidence,
          breakdown: ms.breakdown,
          reason: ms.reason,
          runnerUp: ms.runnerUp,
          matchHash: ms.matchHash,
        };
      }
      // If scorecard was modified after match completion, cache is stale - recalculate!
    }

    // Derive using authoritative calculateForMatch with full match context
    const momResult = this.calculateForMatch(match.firstInnings, match.secondInnings, {
      totalOvers: match.totalOvers,
      winner: match.winner,
      loser: match.loser,
      result: match.result,
      targetScore: match.targetScore,
      ballsRemaining: match.ballsRemaining,
      superOver: options?.superOver,
      match,
    });

    if (momResult) {
      const matchHash =
        this.computeScorecardHash(match) +
        (options?.superOver
          ? `|so:${this.computeScorecardHash({
              firstInnings: options.superOver.innings1,
              secondInnings: options.superOver.innings2,
            } as MatchScorecard)}`
          : '');
      momResult.matchHash = matchHash;
      match.mom = momResult.name;
      match.momStats = {
        playerId: momResult.playerId,
        name: momResult.name,
        team: momResult.team,
        role: momResult.role,
        runs: momResult.runs,
        balls: momResult.balls,
        fours: momResult.fours,
        sixes: momResult.sixes,
        wickets: momResult.wickets,
        bowlingRuns: momResult.bowlingRuns,
        ballsBowled: momResult.ballsBowled,
        points: momResult.totalPoints,
        finalScore: momResult.finalScore,
        confidence: momResult.confidence,
        breakdown: momResult.breakdown,
        reason: momResult.reason,
        runnerUp: momResult.runnerUp,
        matchHash,
      };
    } else {
      match.mom = undefined;
      match.momStats = undefined;
    }

    return momResult;
  }

  /**
   * Calculate a deterministic structural fingerprint of all player statistics in the match.
   * Enables instant detection of post-finalization score corrections or ball edits.
   */
  private static computeScorecardHash(match: MatchScorecard): string {
    const allInnings: InningsData[] = [match.firstInnings, match.secondInnings].filter(Boolean) as InningsData[];

    // Per-player fingerprint — NOT aggregate totals. The previous totals-only
    // hash could not detect runs/wickets being redistributed BETWEEN players
    // (e.g. a historical ball edit moving a boundary from one batter to
    // another), so a stale cached MoM survived exactly the corrections this
    // hash exists to catch.
    const parts: string[] = [];
    // MoM fix round 2 (audit 2, F5): the fingerprint now also covers
    // the match outcome and every fielding-credit source. Previously
    // a correction confined to fielding credit (crediting a catch to
    // a different fielder — exactly the kind of edit the D5
    // dismissal-text fallback invites) or to the result changed no
    // hashed number, so the cached award silently survived it.
    parts.push(
      `match:${match.winner || ''}|${match.loser || ''}|${match.result || ''}|${match.resultType || ''}|${match.superOverResult?.winner || ''}`
    );
    for (const inn of allInnings) {
      parts.push(`inn${inn.inningsNumber}:${inn.totalRuns}/${inn.totalWickets}/${inn.totalBalls}`);
      for (const p of inn.players || []) {
        parts.push(
          `p:${p.name}|${p.runs || 0}|${p.balls || 0}|${p.fours || 0}|${p.sixes || 0}|${p.isDismissed ? 1 : 0}|${p.dismissalType || ''}|${p.fielderName || ''}|${p.dismissalText || ''}`
        );
      }
      for (const b of inn.bowlers || []) {
        parts.push(
          `b:${b.name}|${b.ballsBowled || 0}|${b.runs || 0}|${b.wickets || 0}|${b.maidens || 0}`
        );
      }
      for (const f of inn.fallOfWickets || []) {
        parts.push(
          `fow:${f.player || ''}|${f.fielder || ''}|${f.bowler || ''}|${f.dismissalType || ''}|${f.wicket || 0}`
        );
      }
    }

    return parts.join(';');
  }

  /**
   * Verify if the cached momStats on the match scorecard is still consistent with the
   * underlying player statistics in the innings data. Detects post-finalization score corrections.
   */
  private static isScorecardConsistentWithMom(match: MatchScorecard): boolean {
    if (!match.momStats || !match.mom) return false;
    const ms = match.momStats;
    const currentHash = this.computeScorecardHash(match);

    // If cached momStats contains matchHash, verify scorecard fingerprint directly
    if (ms.matchHash) {
      // F9-α: a hash with a |so: suffix was computed WITH super-over
      // innings. Plain callers (no SO data) accept it when the main
      // match part still matches, so surfaces keep serving the
      // SO-inclusive award instead of flip-flopping.
      const mainPart = ms.matchHash.split('|so:')[0];
      return mainPart === currentHash;
    }

    // Fallback verification for legacy scorecards without matchHash
    const allInnings: InningsData[] = [match.firstInnings, match.secondInnings].filter(Boolean) as InningsData[];

    let currentRuns = 0;
    let currentBalls = 0;
    let currentWickets = 0;
    let currentBallsBowled = 0;
    let found = false;

    const msName = playerNameKey(ms.name);
    const msTeam = ms.team ? teamNameKey(ms.team) : undefined;

    for (const inn of allInnings) {
      for (const p of inn.players || []) {
        const pName = playerNameKey(p.name);
        // Phase 1: the stored playerId is the candidate's stable id
        // when one exists (evaluateCandidate emits stableId || id),
        // so match the record's stable playerId as well as the
        // positional id the legacy check used.
        const matchesId =
          (ms.playerId && p.id && ms.playerId === p.id) ||
          (ms.playerId && p.playerId && ms.playerId === p.playerId);
        const matchesName = pName === msName && (!msTeam || !inn.team || teamNameKey(inn.team) === msTeam);
        if (matchesId || matchesName) {
          found = true;
          currentRuns += p.runs || 0;
          currentBalls += p.balls || 0;
        }
      }
      for (const b of inn.bowlers || []) {
        const bName = playerNameKey(b.name);
        const matchesId =
          (ms.playerId && b.id && ms.playerId === b.id) ||
          (ms.playerId && b.playerId && ms.playerId === b.playerId);
        const matchesName = bName === msName && (!msTeam || !inn.bowlingTeam || inn.bowlingTeam.toLowerCase() === msTeam);
        if (matchesId || matchesName) {
          found = true;
          currentWickets += b.wickets || 0;
          currentBallsBowled += b.ballsBowled || 0;
        }
      }
    }

    if (!found) return false;

    return (
      ms.runs === currentRuns &&
      ms.balls === currentBalls &&
      ms.wickets === currentWickets &&
      ms.ballsBowled === currentBallsBowled
    );
  }

  // ==========================================
  // CANDIDATE EVALUATION ENGINE
  // ==========================================

  /**
   * Audit fix L2: bowler dot balls including the innings' final
   * partial over. overHistory only contains COMPLETED overs, so the
   * bowler who was mid-over when an innings ended (most successful
   * chases) lost up to 5 dot balls. The candidate's bowler record is
   * merged across innings, so locate the innings where this bowler
   * is the current bowler and merge its partial over log.
   */
  private static bowlerDotBallsWithPartialOver(
    bowler: Bowler | undefined,
    candidate: { name: string; team: string; stableId?: string },
    inningsList: (InningsData | undefined)[]
  ): number {
    if (!bowler) return 0;
    let partial: string[] | undefined;
    for (const inn of inningsList) {
      if (!inn || !inn.bowlers) continue;
      if ((inn.bowlingTeam || '').toLowerCase() !== (candidate.team || '').toLowerCase()) continue;
      // A8: the candidate may be the REPLACED bowler of a split
      // partial over, not only the current bowler — locate his
      // own record; partialOverLogForBowler filters his stamped
      // entries.
      const idx = inn.bowlers.findIndex((b: any) =>
        candidate.stableId && b.playerId
          ? b.playerId === candidate.stableId
          : playerNameKey(b.name) === playerNameKey(candidate.name),
      );
      const current = idx >= 0 ? inn.bowlers[idx] : undefined;
      // Phase 1: when both the candidate and the current-bowler
      // record carry stable ids, identity decides (two same-named
      // bowlers must not borrow each other's partial over); the
      // name match remains the fallback for id-less records.
      const matches =
        current &&
        (candidate.stableId && current.playerId
          ? current.playerId === candidate.stableId
          : playerNameKey(current.name) === playerNameKey(candidate.name));
      if (matches) {
        partial = DotBallAnalytics.partialOverLogForBowler(inn, idx);
        if (partial) break;
      }
    }
    return DotBallAnalytics.countBowlerDotBallsFromOvers(bowler.overHistory, partial);
  }

  private static evaluateCandidate(params: {
    item: {
      id: string;
      stableId?: string;
      name: string;
      team: string;
      player?: Player;
      bowler?: Bowler;
      inningsNumber: number;
    };
    firstInnings?: InningsData;
    secondInnings?: InningsData;
    benchmarks: MatchBenchmarks;
    fieldingData?: { catches: number; runOuts: number; stumpings: number; team: string };
    hasFieldingDataAcrossMatch: boolean;
    winner?: string;
    loser?: string;
    options: MotmOptions;
  }): UniversalMotmCandidate {
    const { item, firstInnings, secondInnings, benchmarks, fieldingData, hasFieldingDataAcrossMatch, winner, options } = params;

    const batter = item.player;
    const bowler = item.bowler;

    const runs = batter?.runs || 0;
    const balls = batter?.balls || 0;
    const fours = batter?.fours || 0;
    const sixes = batter?.sixes || 0;
    const sr = strikeRate(runs, balls);

    const wickets = bowler?.wickets || 0;
    const bowlingRuns = bowler?.runs || 0;
    const ballsBowled = bowler?.ballsBowled || 0;
    const maidens = bowler?.maidens || 0;
    const er = economyRate(bowlingRuns, ballsBowled);
    const dotBalls = bowler
      ? this.bowlerDotBallsWithPartialOver(bowler, item, [firstInnings, secondInnings])
      : 0;

    const catches = fieldingData?.catches || 0;
    const runOuts = fieldingData?.runOuts || 0;
    const stumpings = fieldingData?.stumpings || 0;

    const rawEvidence: string[] = [];

    // D8: this team's super-over runs, for the teamShare denominator.
    const superOverTeamRuns = [options.superOver?.innings1, options.superOver?.innings2].reduce(
      (acc, inn) =>
        acc + (inn && teamNameKey(inn.team) === teamNameKey(item.team) ? inn.totalRuns || 0 : 0),
      0
    );

    // 1. Batting Impact (0 - 100)
    const battingResult = this.calculateBattingImpact({
      player: batter,
      firstInnings,
      secondInnings,
      benchmarks,
      team: item.team,
      winner,
      rawEvidence,
      options,
      superOverTeamRuns,
    });

    // 2. Bowling Impact (0 - 100)
    const bowlingResult = this.calculateBowlingImpact({
      bowler,
      firstInnings,
      secondInnings,
      benchmarks,
      team: item.team,
      winner,
      rawEvidence,
    });

    // 3. Fielding Impact (0 - 100)
    const fieldingResult = this.calculateFieldingImpact({
      catches,
      runOuts,
      stumpings,
      rawEvidence,
    });

    // MoM fix round 2 (audit 2, F3): meaningful-participation
    // predicates, computed once here because THREE consumers need
    // them — the role label, the weight branch, and the pressure
    // inputs below. A discipline is meaningful when it is a real
    // sample of work, mirroring the thresholds the role label has
    // always used.
    const hasMeaningfulBattingEarly = runs >= benchmarks.benchmarkRuns * 0.25 || balls >= 6;
    const hasMeaningfulBowlingEarly = ballsBowled >= 6 || wickets > 0;

    // 4. Pressure / Clutch Score (0 - 100)
    // F3 (continued): a TOKEN batting cameo must not leak into the
    // pressure score through its phase flags either — a 5-off-4
    // #9 whose dismissal happened to fall in the death segment was
    // collecting the +15 death-overs batting bonus his DNB twin
    // never got, leaving a +1.9 residual after the weight fix.
    // When the batting is not meaningful, pressure sees a neutral
    // batting result (no finisher / crisis / death-span credit);
    // genuine participants are untouched.
    const pressureResult = this.calculatePressureImpact({
      batter,
      bowler,
      battingResult: hasMeaningfulBattingEarly
        ? battingResult
        : { score: 0, isFinisherNotOut: false, crisisRecovery: false, deathOversImpact: false },
      bowlingResult,
      firstInnings,
      secondInnings,
      benchmarks,
      team: item.team,
      winner,
      // Audit fix L9: the super-over pressure bonus is earned only by
      // candidates who actually appeared in the super over.
      superOver: this.candidateAppearedInSuperOver(item, options.superOver)
        ? options.superOver
        : undefined,
      fieldingData,
      rawEvidence,
    });

    // 5. Result Impact (0 - 100)
    const resultImpact = this.calculateResultImpact({
      team: item.team,
      winner,
      battingResult,
      bowlingResult,
      benchmarks,
      rawEvidence,
      options,
    });

    // Determine Player Role
    const hasBatting = balls > 0 || runs > 0;
    const hasBowling = ballsBowled > 0;
    // MoM fix round 2 (audit 2, F3): the role LABEL and the weight
    // BRANCH were decided by different tests — the label needed a
    // meaningful second discipline, but the weights flipped to the
    // all-rounder branch on the FIRST ball of one, so a token
    // 5-ball spell (impact literally 0 after TAIMUR'S RULE gating)
    // cost a 60-off-40 batter 4.3 points of pure dilution, and a
    // 5-off-4 cameo cost a 4/25 bowler 8.7. The predicates computed
    // above (before the pressure call) now drive both: a discipline
    // counts toward the weights only when it is a meaningful
    // participation, exactly as the label has always required.
    // Below the threshold the token discipline is ignored by the
    // weight branch (its impact excluded too).
    const hasMeaningfulBatting = hasMeaningfulBattingEarly;
    const hasMeaningfulBowling = hasMeaningfulBowlingEarly;
    const hasFieldingEvents = catches + runOuts + stumpings > 0;
    let role: PlayerRole = 'Batsman';

    if (hasBatting && hasBowling) {
      role = hasMeaningfulBatting && hasMeaningfulBowling ? 'All-rounder' : (hasMeaningfulBowling ? 'Bowler' : 'Batsman');
    } else if (hasBowling) {
      role = 'Bowler';
    } else if (stumpings > 0 && !hasBowling) {
      role = 'Wicketkeeper';
    } else {
      role = 'Batsman';
    }

    // Dynamic Weight Redistribution
    const weights = this.redistributeWeights({
      hasBatting,
      hasBowling,
      hasMeaningfulBatting,
      hasMeaningfulBowling,
      hasFieldingEvents,
      hasFieldingDataAcrossMatch,
      role,
      battingImpact: battingResult.score,
      bowlingImpact: bowlingResult.score,
    });

    // Context Modifier (0.90 to 1.10)
    const contextModifier = this.calculateContextModifier({
      battingResult,
      bowlingResult,
      benchmarks,
      isWinner: Boolean(winner && teamNameKey(item.team) === teamNameKey(winner)),
      role,
      rawEvidence,
    });

    // Weighted Base Score
    const baseScore =
      weights.batting * battingResult.score +
      weights.bowling * bowlingResult.score +
      weights.fielding * fieldingResult.score +
      weights.pressure * pressureResult.score +
      weights.result * resultImpact;

    // Final Clamped MOTM Score (0 - 100)
    const rawFinalScore = Math.max(0, Math.min(100, baseScore * contextModifier));
    const finalScore = Number(rawFinalScore.toFixed(1));

    const breakdown: MotmBreakdown = {
      battingImpact: Number((weights.batting * battingResult.score).toFixed(1)),
      bowlingImpact: Number((weights.bowling * bowlingResult.score).toFixed(1)),
      fieldingImpact: Number((weights.fielding * fieldingResult.score).toFixed(1)),
      pressureImpact: Number((weights.pressure * pressureResult.score).toFixed(1)),
      resultImpact: Number((weights.result * resultImpact).toFixed(1)),
    };

    return {
      // F9-β4: report the stable identity when one is known.
      playerId: item.stableId || item.id,
      playerName: item.name,
      team: item.team,
      role,
      finalScore,
      baseScore: Number(baseScore.toFixed(2)),
      contextModifier: Number(contextModifier.toFixed(3)),
      // Audit fix C1: no fabricated confidence. evaluateMatch assigns
      // every candidate a computed confidence after ranking (winner
      // and runners-up alike, via calculateConfidenceScore); this 0
      // is a placeholder that is never surfaced.
      confidence: 0,
      breakdown,
      weights,
      stats: {
        runs,
        balls,
        fours,
        sixes,
        strikeRate: sr,
        wickets,
        bowlingRuns,
        ballsBowled,
        economy: er,
        maidens,
        dotBalls,
        catches,
        runOuts,
        stumpings,
      },
      details: {
        teamRunsShare: battingResult.teamShare,
        strikeRateDiff: Number((sr - benchmarks.parStrikeRate).toFixed(1)),
        economyDiff: Number((benchmarks.parRunRate - er).toFixed(1)),
        isFinisherNotOut: battingResult.isFinisherNotOut,
        crisisRecovery: battingResult.crisisRecovery,
        deathOversImpact: battingResult.deathOversImpact || bowlingResult.deathOversImpact,
        powerplayImpact: battingResult.powerplayImpact || bowlingResult.powerplayImpact,
      },
      rawEvidence,
    };
  }

  // ==========================================
  // 1. BATTING IMPACT CALCULATION (0 - 100)
  // ==========================================

  private static calculateBattingImpact(params: {
    player?: Player;
    firstInnings?: InningsData;
    secondInnings?: InningsData;
    benchmarks: MatchBenchmarks;
    team: string;
    winner?: string;
    rawEvidence: string[];
    options?: MotmOptions;
    /** MoM fix 2026-12-07 (audit D8): the batting candidate's runs
     *  are merged across main + super-over innings, so the team's
     *  super-over runs belong in the teamShare denominator. */
    superOverTeamRuns?: number;
  }): {
    score: number;
    teamShare: number;
    isFinisherNotOut: boolean;
    crisisRecovery: boolean;
    deathOversImpact: boolean;
    powerplayImpact: boolean;
  } {
    const { player, firstInnings, secondInnings, benchmarks, team, winner, rawEvidence, options, superOverTeamRuns } = params;

    // MoM fix round 2 (audit 2, F12a): a record with runs but ZERO
    // balls faced is corrupt (import/merge artefact) — no real
    // innings exists, so the discipline scores 0 instead of earning
    // volume/share points for runs that were never faced.
    if (!player || (player.balls || 0) <= 0) {
      return {
        score: 0,
        teamShare: 0,
        isFinisherNotOut: false,
        crisisRecovery: false,
        deathOversImpact: false,
        powerplayImpact: false,
      };
    }

    const runs = player.runs || 0;
    const balls = player.balls || 0;
    const fours = player.fours || 0;
    const sixes = player.sixes || 0;
    const sr = strikeRate(runs, balls);

    // Identify innings played by batter
    const innings = (teamNameKey(firstInnings?.team) === teamNameKey(team))
      ? firstInnings
      : secondInnings;
    // D8: candidate runs are merged across main + super-over innings;
    // the denominator must count the same universe of team runs.
    const teamTotalRuns = Math.max(
      runs,
      (innings?.totalRuns || runs) + (innings ? superOverTeamRuns || 0 : 0)
    );
    const teamShare = teamTotalRuns > 0 ? runs / teamTotalRuns : 0;

    // Detect chase difficulty in low-target matches
    // If target was very low (e.g. 50 in 20-over match), batting pressure was low
    let targetDifficulty = 1.0;
    if (secondInnings && teamNameKey(secondInnings.team) === teamNameKey(team)) {
      const parExpectedTotal = benchmarks.parRunRate * benchmarks.actualOvers;
      const target = options?.targetScore || (firstInnings?.totalRuns ? firstInnings.totalRuns + 1 : teamTotalRuns);
      if (target < parExpectedTotal * 0.45 && benchmarks.actualOvers >= 10) {
        // Very low chase: reduce batting volume multiplier so bowler who restricted opponent to 49 takes precedence
        targetDifficulty = 0.70;
      }
    }

    // 1. Volume Score (relative to dynamic match benchmark)
    const runRatio = runs / benchmarks.benchmarkRuns;
    let volumePoints = (runRatio <= 1.0)
      ? runRatio * MOTM_CONFIG.BATTING.VOLUME_WEIGHT
      : MOTM_CONFIG.BATTING.VOLUME_WEIGHT + (runRatio - 1.0) * MOTM_CONFIG.BATTING.VOLUME_SURPLUS_FACTOR;
    volumePoints *= targetDifficulty;
    volumePoints += Math.min(
      MOTM_CONFIG.BATTING.MAX_TEAM_SHARE_POINTS,
      (teamShare * MOTM_CONFIG.BATTING.TEAM_SHARE_FACTOR) * targetDifficulty
    );

    // 2. Efficiency / Strike Rate Score
    // MoM fix 2026-12-07 (audit D3): the par-efficiency base is earned
    // only with a minimum sample — previously a first-ball duck kept
    // the full 12 base points.
    // MoM fix round 2 (audit 2, F7 + F9): the D3 on/off gate at
    // MIN_BALLS_FOR_SR created a +19.8-point cliff (20 off 2 scored
    // 50.8, 20 off 3 scored 70.6 — one ball was worth twenty points)
    // and still paid a 3-ball duck ~5.75 efficiency points (the SR
    // penalty was shrunk away by the sample weight). The term is now
    // continuous: the raw par-relative value is scaled by a sample
    // ramp min(1, balls/8) that grows from ball 1, with no gate and
    // no second shrinkage inside, so for the same runs fewer balls
    // always scores at least as much as more balls. And a batter
    // with 0 runs earns 0 efficiency points at ANY ball count —
    // a duck is a duck (F9).
    const parSr = benchmarks.parStrikeRate;
    let efficiencyPoints = 0;
    if (runs > 0 && balls > 0) {
      const sampleFactor = Math.min(1, balls / 8);
      const srFactor = parSr > 0 ? (sr - parSr) / (parSr * 0.4) : 0;
      const rawEfficiency = MOTM_CONFIG.BATTING.PAR_EFFICIENCY_BASE + srFactor * 10;
      efficiencyPoints = Math.max(
        0,
        Math.min(MOTM_CONFIG.BATTING.MAX_EFFICIENCY_POINTS, rawEfficiency * sampleFactor)
      );
    }

    // Boundary bonus
    const boundaryRuns = fours * 4 + sixes * 6;
    const boundaryPct = runs > 0 ? (boundaryRuns / runs) * 100 : 0;
    let boundaryBonus = 0;
    if (boundaryPct >= 50 && runs >= 15) {
      boundaryBonus = Math.min(8, (boundaryPct - 45) * 0.16);
    }
    boundaryBonus += Math.min(6, sixes * 1.5);

    // 3. Situational / Context Bonuses
    let situationBonus = 0;
    let isFinisherNotOut = false;
    let crisisRecovery = false;
    let deathOversImpact = false;
    let powerplayImpact = false;

    const isSecondInnings = (teamNameKey(secondInnings?.team) === teamNameKey(team));
    const isTeamWinner = Boolean(winner && teamNameKey(team) === teamNameKey(winner));

    // MoM fix round 2 (audit 2, F11): a batter who retired hurt and
    // did NOT return left the field — he neither finished the chase
    // nor anchored the innings to its end, so the finisher/anchor
    // bonuses and their "Unbeaten …" narration must not fire. The
    // record is identifiable precisely because resumption CLEARS
    // the retirement marker (EventSourcedMatchEngine.applyResumption
    // resets dismissalType/dismissalText): a retired-hurt batter who
    // returned and finished not out carries no marker and keeps the
    // bonuses legitimately. The dismissalText check covers imported
    // records that carry the retirement only as text.
    const retiredHurtNotReturned =
      isRetiredHurt(player) ||
      (!player.isDismissed &&
        !player.dismissalType &&
        /retire(?:d)?\s+hurt/i.test(player.dismissalText || ''));

    // Finisher Not Out Bonus in Chase
    if (isSecondInnings && isTeamWinner && !player.isDismissed && !retiredHurtNotReturned && runs >= benchmarks.benchmarkRuns * 0.35) {
      situationBonus += MOTM_CONFIG.BATTING.FINISHER_CHASE_BONUS;
      isFinisherNotOut = true;
      rawEvidence.push(`Unbeaten match-finishing innings in a successful chase (${runs}* off ${balls}b)`);
    } else if (!isSecondInnings && !player.isDismissed && !retiredHurtNotReturned && runs >= benchmarks.benchmarkRuns * 0.35) {
      // 1st innings anchor/finisher not out bonus
      situationBonus += MOTM_CONFIG.BATTING.NOT_OUT_ANCHOR_BONUS;
      rawEvidence.push(`Unbeaten anchor innings setting match target (${runs}* off ${balls}b)`);
    }

    // Crisis Recovery Bonus
    const posDigits = String(player.battingPosition || '').match(/\d+/);
    const battingPos = posDigits ? parseInt(posDigits[0], 10) : 1;
    if (battingPos >= 3 && innings?.fallOfWickets && innings.fallOfWickets.length >= 2) {
      const fow2 = innings.fallOfWickets[1];
      if (fow2 && fow2.score <= benchmarks.benchmarkRuns * 0.5) {
        situationBonus += MOTM_CONFIG.BATTING.CRISIS_RECOVERY_BONUS;
        crisisRecovery = true;
        rawEvidence.push(`Rescued team after early collapse (${fow2.wicket}/${fow2.score})`);
      }
    }

    // Phase Impact — MoM fix 2026-12-07 (audit D1): derived from the
    // balls this batter actually faced, not the innings' total
    // length. Previously ANY batter in an innings lasting >= 80% of
    // its allocation was credited with "death-overs impact" — an
    // opener dismissed in over 2 collected the +15 pressure bonus.
    // The batter's span is reconstructed from the fall of wickets:
    // he enters when the previous wicket fell (openers at ball 0,
    // position n >= 3 when wicket n-2 fell) and leaves at his own
    // dismissal, or at the innings' end when not out. A phase counts
    // only when the span overlaps it. Without FoW data the span
    // degrades to the full innings (the old behaviour) — app-native
    // scorecards always carry FoW.
    const inningsTotalBalls = innings?.totalBalls || benchmarks.actualOvers * 6;
    const ballOfOver = (over?: string): number => {
      const v = parseFloat(over || '0');
      return Math.floor(v) * 6 + Math.round((v % 1) * 10);
    };
    const fowList = innings?.fallOfWickets || [];
    let entryBall = 0;
    if (battingPos >= 3) {
      const entryFow = fowList[battingPos - 3];
      if (entryFow) entryBall = ballOfOver(entryFow.over);
    }
    let exitBall = inningsTotalBalls;
    if (player.isDismissed) {
      const ownFow = fowList.find(
        (f) => playerNameKey(f.player) === playerNameKey(player.name)
      );
      if (ownFow) exitBall = ballOfOver(ownFow.over);
    }
    const deathStartBall = inningsTotalBalls * 0.75;
    const powerplayEndBall = inningsTotalBalls * 0.3;
    if (Math.min(exitBall, inningsTotalBalls) > Math.max(entryBall, deathStartBall)) {
      deathOversImpact = true;
    }
    if (Math.min(exitBall, powerplayEndBall) > entryBall) {
      powerplayImpact = true;
    }

    const rawBattingScore = volumePoints + efficiencyPoints + boundaryBonus + situationBonus;
    const score = Math.max(0, Math.min(100, rawBattingScore));

    if (runs > 0) {
      rawEvidence.push(`Batting: ${runs} runs off ${balls} balls (SR: ${sr.toFixed(1)}, ${fours}x4, ${sixes}x6, ${(teamShare * 100).toFixed(0)}% of team total)`);
    }

    return {
      score: Number(score.toFixed(1)),
      teamShare: Number(teamShare.toFixed(3)),
      isFinisherNotOut,
      crisisRecovery,
      deathOversImpact,
      powerplayImpact,
    };
  }

  // ==========================================
  // 2. BOWLING IMPACT CALCULATION (0 - 100)
  // ==========================================

  private static calculateBowlingImpact(params: {
    bowler?: Bowler;
    firstInnings?: InningsData;
    secondInnings?: InningsData;
    benchmarks: MatchBenchmarks;
    team: string;
    winner?: string;
    rawEvidence: string[];
  }): {
    score: number;
    deathOversImpact: boolean;
    powerplayImpact: boolean;
  } {
    const { bowler, firstInnings, secondInnings, benchmarks, rawEvidence } = params;

    // MoM fix round 2 (audit 2, F12a): a record with wickets but ZERO
    // balls bowled is corrupt (import/merge artefact) — economyRate
    // would read 0.00 and the phantom spell scored 54.8+. No balls,
    // no bowling impact, however many wickets the record claims.
    if (!bowler || (bowler.ballsBowled || 0) <= 0) {
      return { score: 0, deathOversImpact: false, powerplayImpact: false };
    }

    const wickets = bowler.wickets || 0;
    const runsConceded = bowler.runs || 0;
    const ballsBowled = bowler.ballsBowled || 0;
    const maidens = bowler.maidens || 0;
    const er = economyRate(runsConceded, ballsBowled);
    const dotBalls = this.bowlerDotBallsWithPartialOver(
      bowler,
      { name: bowler.name, team: params.team, stableId: bowler.playerId },
      [firstInnings, secondInnings]
    );

    // 1. Normalized Wicket Volume — MoM fix round 2 (audit 2, F2):
    // recalibrated so the component no longer saturates at ~3
    // wickets (see the BOWLING config note). The surplus now counts
    // only wickets BEYOND the benchmark (not benchmark+1), and the
    // whole component is capped.
    const wicketRatio = wickets / benchmarks.benchmarkWickets;
    let wicketPoints = Math.min(MOTM_CONFIG.BOWLING.WICKET_VOLUME_MAX, wicketRatio * MOTM_CONFIG.BOWLING.WICKET_RATIO_MULTIPLIER);
    if (wickets > benchmarks.benchmarkWickets) {
      wicketPoints += (wickets - benchmarks.benchmarkWickets) * MOTM_CONFIG.BOWLING.WICKET_SURPLUS_BONUS;
    }
    wicketPoints = Math.min(MOTM_CONFIG.BOWLING.WICKET_POINTS_MAX, wicketPoints);

    // 2. Economy & Run Prevention — MoM fix round 2 (audit 2, F2+F8):
    // the computed curve pays ECONOMY_PAR_BASE at par, grows slowly
    // (DIFF_FACTOR) with a convex tail beyond TAIL_START so elite
    // economy keeps real value, and is BLENDED in below
    // MIN_BALLS_FOR_ECONOMY (base -> computed by balls/6) instead of
    // paying the flat base for 5 balls and the computed value at 6 —
    // that step cost a bowler 6.2 final points for bowling one more
    // (equally expensive) ball.
    const parEr = benchmarks.parRunRate;
    const erDiff = parEr - er; // Positive if bowler was more economical than par
    const tailBonus =
      erDiff > MOTM_CONFIG.BOWLING.ECONOMY_DIFF_TAIL_START
        ? (erDiff - MOTM_CONFIG.BOWLING.ECONOMY_DIFF_TAIL_START) * MOTM_CONFIG.BOWLING.ECONOMY_DIFF_TAIL_FACTOR
        : 0;
    const computedEconomyPoints = Math.max(
      0,
      Math.min(
        MOTM_CONFIG.BOWLING.ECONOMY_MAX_POINTS,
        MOTM_CONFIG.BOWLING.ECONOMY_PAR_BASE + erDiff * MOTM_CONFIG.BOWLING.ECONOMY_DIFF_FACTOR + tailBonus
      )
    );
    let economyPoints: number;
    if (ballsBowled >= MOTM_CONFIG.BOWLING.MIN_BALLS_FOR_ECONOMY) {
      economyPoints = computedEconomyPoints;
    } else {
      economyPoints =
        MOTM_CONFIG.BOWLING.ECONOMY_PAR_BASE +
        (computedEconomyPoints - MOTM_CONFIG.BOWLING.ECONOMY_PAR_BASE) *
          (ballsBowled / MOTM_CONFIG.BOWLING.MIN_BALLS_FOR_ECONOMY);
    }

    // Workload Quota Scaling: ensure a bowler who bowled only 1-2 balls isn't unfairly overrated
    const quotaBalls = Math.max(6, benchmarks.bowlerQuota * 6);
    const workloadFraction = Math.min(1.0, ballsBowled / quotaBalls);
    const workloadMultiplier = Math.max(0.65, workloadFraction);

    // Run Restriction / Defensive Pressure Bonus (especially for 0-wicket or low-wicket economical spells)
    let runRestrictionBonus = 0;
    if (ballsBowled >= quotaBalls * 0.75 && er < parEr) {
      const savingRpo = parEr - er;
      if (wickets === 0) {
        runRestrictionBonus = Math.min(MOTM_CONFIG.BOWLING.RUN_RESTRICTION_MAX_BONUS, savingRpo * MOTM_CONFIG.BOWLING.RUN_RESTRICTION_DIFF_FACTOR);
        rawEvidence.push(`Economical bowling choked scoring rate (${er.toFixed(2)} RPO vs par ${parEr.toFixed(2)})`);
      } else {
        runRestrictionBonus = Math.min(10, savingRpo * 1.8);
      }
    }

    // Dot balls and Maidens bonus (only if accurately tracked)
    const hasDotData = dotBalls > 0 || bowler.overHistory?.some((ov) => ov.log && ov.log.length > 0);
    let dotBonus = 0;
    if (hasDotData && ballsBowled >= 6) {
      const dotBallPct = (dotBalls / ballsBowled) * 100;
      if (dotBallPct >= 50) {
        dotBonus = Math.min(MOTM_CONFIG.BOWLING.MAX_DOT_BONUS, (dotBallPct - 40) * 0.16);
      }
    }
    const maidenBonus = maidens * MOTM_CONFIG.BOWLING.MAIDEN_BONUS;

    // 3. Wicket Quality & Phase Impact
    let qualityBonus = 0;
    let deathOversImpact = false;
    let powerplayImpact = false;

    // Check innings where this bowler bowled for their team
    const checkInningsList = [firstInnings, secondInnings].filter(Boolean) as InningsData[];
    for (const oppInn of checkInningsList) {
      const isBowlerInThisInnings = oppInn.bowlers?.some((b) => {
        if (b.id && bowler.id && b.id === bowler.id) return true;
        const sameTeam = oppInn.bowlingTeam && params.team && teamNameKey(oppInn.bowlingTeam) === teamNameKey(params.team);
        const sameName = playerNameKey(b.name) === playerNameKey(bowler.name);
        return Boolean(sameTeam && sameName);
      });
      if (!isBowlerInThisInnings) continue;

      if (oppInn.fallOfWickets) {
        for (const fow of oppInn.fallOfWickets) {
          // Bug Hunt 7 (2026-12-08): a bowler-less row (imported /
          // legacy cards, run-out rows) must pay NOBODY the quality
          // bonus — the old guard skipped only rows naming SOMEONE
          // ELSE, so every bowler in the innings collected phase /
          // top-order points for wickets he did not take, and the
          // bonus sits outside the economy gate, breaking TAIMUR'S
          // RULE (a wicketless above-par spell must earn exactly 0).
          if (!fow.bowler || playerNameKey(fow.bowler) !== playerNameKey(bowler.name)) {
            continue;
          }
          const overVal = parseFloat(fow.over || '0');
          const ballNum = Math.floor(overVal) * 6 + Math.round((overVal % 1) * 10);
          const phase = this.getMatchPhase(ballNum, benchmarks.actualOvers);

          if (phase === 'Powerplay') {
            powerplayImpact = true;
            qualityBonus += 3;
          } else if (phase === 'Death') {
            deathOversImpact = true;
            qualityBonus += 5;
          }

          const dismissedBatter = oppInn.players?.find(
            (p) => playerNameKey(p.name) === playerNameKey(fow.player)
          );
          if (dismissedBatter) {
            const posDigits = String(dismissedBatter.battingPosition || '').match(/\d+/);
            const pos = posDigits ? parseInt(posDigits[0], 10) : 1;
            if (pos <= 3 || dismissedBatter.runs >= benchmarks.benchmarkRuns * 0.4) {
              qualityBonus += 3;
            }
          }
        }
      }
    }

    // MoM fix round 2 (audit 2, F2): the quality bonus stacked per
    // wicket without limit (phase + top-order per dismissal) and was
    // a quiet second saturation path — a 3-wicket spell could
    // collect 14-24 here alone. Capped as a component.
    qualityBonus = Math.min(MOTM_CONFIG.BOWLING.QUALITY_BONUS_MAX, qualityBonus);

    // Low-scoring pitch multiplier: taking wickets on a low total is premium
    let lowScoringBonus = 0;
    if (benchmarks.isLowScoringMatch && wickets >= 2) {
      lowScoringBonus = MOTM_CONFIG.BOWLING.LOW_SCORING_BONUS;
      rawEvidence.push('Dominant bowling spell on a challenging low-scoring pitch');
    }

    // TAIMUR'S RULE (2026-12-07): a bowler who takes NO wickets must
    // not collect meaningful bowling points merely for bowling. The
    // non-wicket components (economy, run restriction, dot balls,
    // maidens) are gated by an economy factor derived from the par
    // economy: at or above par the factor is 0 (a wicketless spell
    // earns nothing, however many maidens/dots it contains), and it
    // rises linearly to full credit at 25% below par — a genuinely
    // restrictive spell (e.g. 6 RPO in a par-8 match) is tight by
    // any standard. The economy points themselves already scale with
    // the size of the gap, so the gate's job is the separation
    // (restrictive vs par-or-worse), not a second discount: a tight
    // wicketless spell earns real but modest credit, still below a
    // comparable wicket-taking spell because it has no wicket,
    // quality or low-scoring points. Wicket-taking credit is
    // untouched, and wicket-takers keep their non-wicket components
    // ungated. Because the all-rounder secondary weight is driven by
    // this score, a worthless spell also adds ~nothing to an
    // all-rounder's total.
    let nonWicketPoints =
      dotBonus + maidenBonus + runRestrictionBonus + economyPoints * workloadMultiplier;
    if (wickets === 0) {
      const economyFactor =
        parEr > 0 ? Math.max(0, Math.min(1, (parEr - er) / (parEr * 0.25))) : 0;
      if (economyFactor <= 0 && nonWicketPoints > 0) {
        rawEvidence.push(
          `Wicketless spell at or above par economy (${er.toFixed(2)} RPO vs par ${parEr.toFixed(2)}) earned no bowling credit`
        );
      } else if (economyFactor > 0 && nonWicketPoints > 0) {
        rawEvidence.push(
          `Wicketless spell credited on economy alone (${er.toFixed(2)} RPO vs par ${parEr.toFixed(2)})`
        );
      }
      nonWicketPoints *= economyFactor;
    }

    const rawScore = wicketPoints + qualityBonus + lowScoringBonus + nonWicketPoints;
    const score = Math.max(0, Math.min(100, rawScore));

    if (ballsBowled > 0 || wickets > 0) {
      const ovStr = `${Math.floor(ballsBowled / 6)}.${ballsBowled % 6}`;
      rawEvidence.push(`Bowling: ${wickets}/${runsConceded} in ${ovStr} overs (Econ: ${er.toFixed(2)}, ${maidens}m, ${dotBalls} dots)`);
    }

    return {
      score: Number(score.toFixed(1)),
      deathOversImpact,
      powerplayImpact,
    };
  }

  // ==========================================
  // 3. FIELDING IMPACT CALCULATION (0 - 100)
  // ==========================================

  private static calculateFieldingImpact(params: {
    catches: number;
    runOuts: number;
    stumpings: number;
    rawEvidence: string[];
  }): { score: number } {
    const { catches, runOuts, stumpings, rawEvidence } = params;

    if (catches === 0 && runOuts === 0 && stumpings === 0) {
      return { score: 0 };
    }

    const rawPoints = catches * 25 + runOuts * 30 + stumpings * 25;
    const score = Math.max(0, Math.min(100, rawPoints));

    const parts: string[] = [];
    if (catches > 0) parts.push(`${catches} catch${catches > 1 ? 'es' : ''}`);
    if (runOuts > 0) parts.push(`${runOuts} run-out${runOuts > 1 ? 's' : ''}`);
    if (stumpings > 0) parts.push(`${stumpings} stumping${stumpings > 1 ? 's' : ''}`);
    rawEvidence.push(`Fielding: ${parts.join(', ')}`);

    return { score: Number(score.toFixed(1)) };
  }

  // ==========================================
  // 4. PRESSURE / CLUTCH SCORE (0 - 100)
  // ==========================================

  /**
   * Audit fix L9: did this candidate actually PARTICIPATE in the
   * super over (batted — faced/scored/was dismissed — or bowled a
   * ball)? Previously the mere existence of super-over innings
   * granted every candidate the +25 pressure bonus and credited
   * the winner with a "decisive Super Over" performance in the
   * generated reason, including players who never appeared in it.
   */
  private static candidateAppearedInSuperOver(
    candidate: { name: string; team: string; stableId?: string },
    superOver?: { innings1?: InningsData; innings2?: InningsData; winner?: string }
  ): boolean {
    if (!superOver || !candidate?.name) return false;
    const nameKey = playerNameKey(candidate.name);
    const teamKey = (candidate.team || '').toLowerCase();
    if (!nameKey) return false;

    // Legacy callers may supply only the super-over WINNER, with no
    // innings data to verify individual participation against. In
    // that case credit is limited to the winning team's players —
    // the previous behaviour credited every candidate in the match.
    if (!superOver.innings1 && !superOver.innings2) {
      return Boolean(superOver.winner) && teamKey === (superOver.winner || '').toLowerCase();
    }

    const participated = (
      records: (Player | Bowler)[] | undefined,
      recordTeam: string | undefined,
      active: (r: Player | Bowler) => boolean
    ): boolean => {
      if (!records || (recordTeam || '').toLowerCase() !== teamKey) return false;
      return records.some((r) => {
        if (!active(r)) return false;
        if (candidate.stableId && r.playerId && r.playerId === candidate.stableId) return true;
        return playerNameKey(r.name || '') === nameKey;
      });
    };

    for (const inn of [superOver.innings1, superOver.innings2]) {
      if (!inn) continue;
      if (
        participated(inn.players, inn.team, (r) => {
          const p = r as Player;
          return (p.balls || 0) > 0 || (p.runs || 0) > 0 || Boolean(p.isDismissed);
        })
      ) {
        return true;
      }
      if (participated(inn.bowlers, inn.bowlingTeam, (r) => ((r as Bowler).ballsBowled || 0) > 0)) {
        return true;
      }
    }
    return false;
  }

  private static calculatePressureImpact(params: {
    batter?: Player;
    bowler?: Bowler;
    battingResult: { score: number; isFinisherNotOut: boolean; crisisRecovery: boolean; deathOversImpact: boolean };
    bowlingResult: { score: number; deathOversImpact: boolean; powerplayImpact: boolean };
    firstInnings?: InningsData;
    secondInnings?: InningsData;
    benchmarks: MatchBenchmarks;
    team: string;
    winner?: string;
    superOver?: MotmOptions['superOver'];
    fieldingData?: { catches: number; runOuts: number; stumpings: number };
    rawEvidence: string[];
  }): { score: number } {
    const { batter, bowler, battingResult, bowlingResult, benchmarks, team, winner, superOver, fieldingData, rawEvidence } = params;

    // MoM fix 2026-12-07 (audit D3): the 50-point pressure base is
    // gated on participation. Previously EVERY candidate started at
    // 50, so a winning-team passenger who faced one ball for 0 began
    // with ~15-24 free final points (pressure floor + efficiency
    // base + winner base), compressing the whole field. A candidate
    // participates by facing a minimum batting sample (or scoring at
    // all), bowling a minimum sample (or taking a wicket), or
    // recording a fielding event. Bonuses below are unchanged, so
    // genuine performers keep the same pressure scores as before.
    const participated =
      (batter != null &&
        // MoM fix round 2 (audit 2, F9): a SCORELESS batting
        // appearance counts as participation only once it is a
        // real sample (6+ balls — a genuine blocker / watchful
        // start). The D3 gate fired at 3 balls, so a 3-ball duck
        // still collected the 50-point pressure base (~+5 final)
        // on top of the efficiency residual F9 removes in the
        // batting impact itself — the audit's "0 off 3 ≈ 0 off 2,
        // result base only" acceptance needs both leaks closed.
        // Any scoring batter still participates from ball 1.
        ((batter.balls || 0) >= 6 || (batter.runs || 0) > 0)) ||
      (bowler != null &&
        ((bowler.ballsBowled || 0) >= MOTM_CONFIG.BOWLING.MIN_BALLS_FOR_ECONOMY ||
          (bowler.wickets || 0) > 0)) ||
      (fieldingData != null &&
        fieldingData.catches + fieldingData.runOuts + fieldingData.stumpings > 0);

    let clutchPoints = participated ? 50 : 0;

    // Chase Pressure
    if (battingResult.isFinisherNotOut) {
      clutchPoints += 25;
    }
    if (battingResult.crisisRecovery) {
      clutchPoints += 20;
    }
    if (battingResult.deathOversImpact) {
      clutchPoints += 15;
    }

    // All-Round Dual-Threat Pressure bonus
    if (battingResult.score >= 40 && bowlingResult.score >= 40) {
      clutchPoints += 20;
    }

    // Bowling Pressure: Death Overs Defense
    if (bowlingResult.deathOversImpact) {
      const er = bowler ? economyRate(bowler.runs, bowler.ballsBowled) : 99;
      if (er <= benchmarks.parRunRate) {
        clutchPoints += 25;
        rawEvidence.push(`High-pressure death overs defense with sub-par economy (${er.toFixed(2)})`);
      }
    }

    // Super Over clutch contribution
    if (superOver) {
      clutchPoints += 25;
      rawEvidence.push('Super Over high-pressure performance');
    }

    // Defending low totals bonus
    const isWinner = Boolean(winner && teamNameKey(team) === teamNameKey(winner));
    if (isWinner && bowlingResult.score >= 50) {
      clutchPoints += 15;
    }

    const score = Math.max(0, Math.min(100, clutchPoints));
    return { score: Number(score.toFixed(1)) };
  }

  /**
   * MoM fix round 2 (audit 2, F6): the super-over winner, from
   * whichever channel carries it — an explicit superOver.winner,
   * the scorecard's structured superOverResult, or the result text
   * itself ("Match Tied (Alpha won the Super Over)", "Alpha won
   * the Super Over", "Alpha won via Super Over"). Returns undefined
   * when no channel names one (a plain tie stays a tie).
   */
  private static deriveSuperOverWinner(options?: MotmOptions): string | undefined {
    if (!options) return undefined;
    if (options.superOver?.winner) return options.superOver.winner;
    const fromCard = options.match?.superOverResult?.winner;
    if (fromCard) return fromCard;
    const texts = [options.result, options.match?.result, options.match?.superOverResult?.resultText];
    for (const text of texts) {
      if (!text) continue;
      const parenthesised = text.match(/\(([^()]+?)\s+won\s+(?:the|via)\s+super\s+over\)/i);
      if (parenthesised) return parenthesised[1].trim();
      const plain = text.match(/^(.+?)\s+won\s+(?:the|via)\s+super\s+over/i);
      if (plain) return plain[1].trim();
    }
    return undefined;
  }

  // ==========================================
  // 5. RESULT IMPACT (0 - 100)
  // ==========================================

  private static calculateResultImpact(params: {
    team: string;
    winner?: string;
    battingResult: { score: number; teamShare: number; isFinisherNotOut: boolean };
    bowlingResult: { score: number };
    benchmarks: MatchBenchmarks;
    rawEvidence: string[];
    options?: MotmOptions;
  }): number {
    const { team, winner, battingResult, bowlingResult, rawEvidence, options } = params;

    // MoM fix 2026-12-07 (audit D4): a match decided by a super over
    // has a real winner. Previously the result text ("Match Tied
    // (X won the Super Over)") tripped the tie check, so EVERY
    // candidate — including the players who actually won the super
    // over — received the flat TIE_NEUTRAL and the SO hero finished
    // behind players from the team that lost it. When a super-over
    // winner is known it is the match winner for result purposes.
    const superOverWinner = this.deriveSuperOverWinner(options);
    const effectiveWinner = superOverWinner || winner;

    const isTie =
      !superOverWinner &&
      (!effectiveWinner ||
        effectiveWinner === 'Both Teams' ||
        (options?.match && isMatchTie(options.match)) ||
        options?.match?.resultType === 'TIE' ||
        options?.result?.toLowerCase().includes('tie') ||
        options?.match?.result?.toLowerCase().includes('tie'));

    if (isTie) {
      return MOTM_CONFIG.RESULT.TIE_NEUTRAL;
    }

    const isWinner = teamNameKey(team) === teamNameKey(effectiveWinner!);

    if (isWinner) {
      let winScore = MOTM_CONFIG.RESULT.WINNER_BASE;
      if (battingResult.teamShare >= 0.35 || battingResult.isFinisherNotOut) {
        winScore += MOTM_CONFIG.RESULT.WINNER_SHARE_BONUS;
      }
      if (bowlingResult.score >= 45) {
        winScore += MOTM_CONFIG.RESULT.WINNER_BOWLING_BONUS;
      }
      return Math.min(100, winScore);
    } else {
      // Losing side (Requirement #14: Lone warrior protection)
      let lossScore = MOTM_CONFIG.RESULT.LOSER_BASE;
      if (battingResult.teamShare >= MOTM_CONFIG.RESULT.LONE_WARRIOR_HEROIC_SHARE) {
        lossScore += MOTM_CONFIG.RESULT.LONE_WARRIOR_HEROIC_BONUS;
        rawEvidence.push(`Sensational solo performance from losing side (${(battingResult.teamShare * 100).toFixed(0)}% of team total)`);
      } else if (battingResult.teamShare >= MOTM_CONFIG.RESULT.LONE_WARRIOR_SOLID_SHARE) {
        lossScore += MOTM_CONFIG.RESULT.LONE_WARRIOR_SOLID_BONUS;
      }
      if (bowlingResult.score >= 55) {
        lossScore += 25;
      }
      return Math.min(MOTM_CONFIG.RESULT.LOSER_MAX, lossScore);
    }
  }

  // ==========================================
  // DYNAMIC WEIGHT REDISTRIBUTION
  // ==========================================

  /**
   * Audit fix M4: every role must compete on the SAME total weight
   * budget. The raw redistribution below gave specialists exactly
   * 1.00 but balanced all-rounders up to ~1.26 (and specialists
   * only 0.95 when no fielding data exists), so cross-role score
   * comparisons were not made on one scale. Normalise here: scale
   * every component by 1/sum so each candidate's weights total the
   * common budget of 1.00. (The +0.07 dual-threat CONTEXT modifier
   * is separate from weights and is deliberately untouched.)
   */
  private static redistributeWeights(params: {
    hasBatting: boolean;
    hasBowling: boolean;
    hasMeaningfulBatting: boolean;
    hasMeaningfulBowling: boolean;
    hasFieldingEvents: boolean;
    hasFieldingDataAcrossMatch: boolean;
    role: PlayerRole;
    battingImpact: number;
    bowlingImpact: number;
  }): MotmWeights {
    const raw = this.redistributeWeightsRaw(params);
    const sum = raw.batting + raw.bowling + raw.fielding + raw.pressure + raw.result;
    if (!(sum > 0) || Math.abs(sum - 1) < 1e-9) return raw;
    const scale = 1 / sum;
    return {
      batting: Number((raw.batting * scale).toFixed(3)),
      bowling: Number((raw.bowling * scale).toFixed(3)),
      fielding: Number((raw.fielding * scale).toFixed(3)),
      pressure: Number((raw.pressure * scale).toFixed(3)),
      result: Number((raw.result * scale).toFixed(3)),
    };
  }

  private static redistributeWeightsRaw(params: {
    hasBatting: boolean;
    hasBowling: boolean;
    hasMeaningfulBatting: boolean;
    hasMeaningfulBowling: boolean;
    hasFieldingEvents: boolean;
    hasFieldingDataAcrossMatch: boolean;
    role: PlayerRole;
    battingImpact: number;
    bowlingImpact: number;
  }): MotmWeights {
    const {
      hasBatting,
      hasBowling,
      hasMeaningfulBatting,
      hasMeaningfulBowling,
      hasFieldingEvents,
      hasFieldingDataAcrossMatch,
      role,
      battingImpact,
      bowlingImpact,
    } = params;

    const wFld = hasFieldingDataAcrossMatch ? MOTM_CONFIG.WEIGHTS.SPECIALIST_FIELDING : 0.00;
    const wPrs = MOTM_CONFIG.WEIGHTS.SPECIALIST_PRESSURE;
    const wRes = MOTM_CONFIG.WEIGHTS.SPECIALIST_RESULT;

    // MoM fix round 2 (audit 2, F1a): fielding-led candidates — no
    // meaningful batting or bowling, but real fielding events. The
    // old fall-through gave them the all-rounder branch (0.70 of
    // weight parked on a zero batting score, fielding normalised to
    // 0.109), capping a perfect fielding game at 22.7 final points.
    // Dedicated split (see the WEIGHTS config note): fielding leads,
    // the token disciplines share a small allowance (their impacts
    // are token-level by construction here), pressure/result keep
    // their standard shares.
    if (!hasMeaningfulBatting && !hasMeaningfulBowling && hasFieldingEvents) {
      return {
        batting: MOTM_CONFIG.WEIGHTS.FIELDING_LED_DISCIPLINE,
        bowling: MOTM_CONFIG.WEIGHTS.FIELDING_LED_DISCIPLINE,
        fielding: MOTM_CONFIG.WEIGHTS.FIELDING_LED_FIELDING,
        pressure: wPrs,
        result: wRes,
      };
    }

    // MoM fix round 2 (audit 2, F1b): the Wicketkeeper branch was
    // dead code — dispatch used the raw has-batted flag, so a keeper
    // who batted was captured by the specialist-batsman branch
    // before this one could run, and a keeper who did not bat fell
    // into the all-rounder branch. Dispatching on the role label
    // (which requires stumpings > 0 and no bowling) makes the 0.15
    // fielding weight reachable: adding a stumping now actually
    // changes the keeper's weights.
    if (role === 'Wicketkeeper') {
      return {
        batting: MOTM_CONFIG.WEIGHTS.KEEPER_PRIMARY,
        bowling: 0.00,
        fielding: MOTM_CONFIG.WEIGHTS.KEEPER_FIELDING,
        pressure: wPrs,
        result: wRes,
      };
    }

    // MoM fix round 2 (audit 2, F3): specialist branches key on
    // MEANINGFUL participation, not on any participation. A batter
    // with a token 5-ball spell is a specialist batsman for weight
    // purposes (the spell's impact is excluded, not diluted into);
    // a bowler with a 5-off-4 cameo is a specialist bowler.
    if (hasMeaningfulBatting && !hasMeaningfulBowling) {
      // Specialist Batsman
      return {
        batting: MOTM_CONFIG.WEIGHTS.SPECIALIST_PRIMARY,
        bowling: 0.00,
        fielding: wFld,
        pressure: wPrs,
        result: wRes,
      };
    }

    if (hasMeaningfulBowling && !hasMeaningfulBatting) {
      // Specialist Bowler
      return {
        batting: 0.00,
        bowling: MOTM_CONFIG.WEIGHTS.SPECIALIST_PRIMARY,
        fielding: wFld,
        pressure: wPrs,
        result: wRes,
      };
    }

    if (hasMeaningfulBatting && hasMeaningfulBowling) {
      // Genuine all-rounder — MoM fix round 2 (audit 2, F4): the
      // split is a CONTINUOUS function of the secondary discipline's
      // EFFECTIVE share of the two impacts. The old "balanced
      // all-rounder" band (dominant >= 30 && secondary >= 25) was a
      // cliff: crossing it collapsed the primary weight (0.61 ->
      // 0.46 normalised), so taking a first wicket could lower the
      // final score. Here both weights move smoothly, and at share
      // 0 the split reduces to the old primary-heavy 0.70 / 0.08,
      // so a worthless-but-real second discipline behaves exactly
      // as before. The share is scaled by the secondary's absolute
      // substance (× min(1, secondary / 70)): a weak-but-nonzero
      // secondary (impact 25 — one wicket in two overs) is a 32%
      // raw share of a 54-point primary, yet it must barely move
      // the weights, or the first wicket's own points are eaten by
      // re-weighting the primary away (the residual non-monotonic
      // dip a pure-share split left behind). A genuinely balanced
      // performance (both impacts >= 70) uses the full share and
      // approaches the old balanced band (0.55 / 0.43 at 0.5).
      const isBattingDominant = battingImpact >= bowlingImpact;
      const dominantScore = isBattingDominant ? battingImpact : bowlingImpact;
      const secondaryScore = isBattingDominant ? bowlingImpact : battingImpact;
      const rawShare = secondaryScore / (dominantScore + secondaryScore || 1);
      const secondaryShare = rawShare * Math.min(1, secondaryScore / 70);

      const dominantWeight =
        MOTM_CONFIG.WEIGHTS.ALL_ROUNDER_PRIMARY_BASE -
        MOTM_CONFIG.WEIGHTS.AR_DOMINANT_SHARE_SLOPE * secondaryShare;
      // The secondary FLOOR is substance-ramped too: at secondary
      // impact 0 the branch must reduce to the specialist split
      // (secondary weight 0), or merely BOWLING a scoreless
      // 6-ball spell — which flips the branch — would dilute the
      // primary through normalisation alone (final 58.4 -> 53.5
      // for adding a zero-impact spell in the audit sweep).
      const secondaryWeight =
        (MOTM_CONFIG.WEIGHTS.AR_SECONDARY_FLOOR +
          MOTM_CONFIG.WEIGHTS.AR_SECONDARY_SHARE_SLOPE * secondaryShare) *
        Math.min(1, secondaryScore / 10);

      return {
        batting: Number((isBattingDominant ? dominantWeight : secondaryWeight).toFixed(3)),
        bowling: Number((isBattingDominant ? secondaryWeight : dominantWeight).toFixed(3)),
        fielding: Number(wFld.toFixed(3)),
        pressure: Number(wPrs.toFixed(3)),
        result: Number(wRes.toFixed(3)),
      };
    }

    // Fallback: neither discipline is meaningful and there are no
    // fielding events (passengers, DNB records, token-only cameos).
    // Keep the legacy specialist split for whichever discipline the
    // player actually appeared in, so a winning-team passenger's
    // score stays the result base alone (~8.0).
    if (hasBowling && !hasBatting) {
      return {
        batting: 0.00,
        bowling: MOTM_CONFIG.WEIGHTS.SPECIALIST_PRIMARY,
        fielding: wFld,
        pressure: wPrs,
        result: wRes,
      };
    }
    return {
      batting: MOTM_CONFIG.WEIGHTS.SPECIALIST_PRIMARY,
      bowling: 0.00,
      fielding: wFld,
      pressure: wPrs,
      result: wRes,
    };
  }

  // ==========================================
  // CONTEXT MODIFIER (Strictly 0.90 to 1.10)
  // ==========================================

  private static calculateContextModifier(params: {
    battingResult: { score: number; teamShare: number };
    bowlingResult: { score: number };
    benchmarks: MatchBenchmarks;
    isWinner: boolean;
    role: PlayerRole;
    rawEvidence: string[];
  }): number {
    const { battingResult, bowlingResult, isWinner, benchmarks } = params;

    let modifier = 1.0;

    // Solo warrior carrying the team (e.g. scored > 50% of team runs)
    if (battingResult.teamShare >= 0.50) {
      modifier += 0.05;
    } else if (battingResult.teamShare >= 0.40) {
      modifier += 0.03;
    }

    // High all-round versatility bonus
    if (battingResult.score >= 40 && bowlingResult.score >= 40) {
      modifier += 0.07;
    }

    // Low-scoring dogfight defense
    if (benchmarks.isLowScoringMatch && bowlingResult.score >= 50) {
      modifier += 0.04;
    }

    // Winning match-winning contribution
    if (isWinner && (battingResult.score >= 70 || bowlingResult.score >= 70)) {
      modifier += 0.03;
    }

    // Clamp strictly within [0.90, 1.10] as per Requirement #21
    return Math.max(0.90, Math.min(1.10, modifier));
  }

  // ==========================================
  // CONFIDENCE SCORE CALCULATION
  // ==========================================

  private static calculateConfidenceScore(params: {
    scoreGap: number;
    actualOvers: number;
    hasFieldingData: boolean;
    hasBallLogs: boolean;
    winner: UniversalMotmCandidate;
    runnerUp?: UniversalMotmCandidate;
  }): number {
    const { scoreGap, actualOvers, hasFieldingData, hasBallLogs } = params;

    let confidence = 0.88;

    // Score gap between winner and runner-up
    if (scoreGap >= 10.0) {
      confidence += 0.07;
    } else if (scoreGap >= 5.0) {
      confidence += 0.04;
    } else if (scoreGap < 1.5) {
      confidence -= 0.12; // Very tight contest
    }

    // Data Completeness
    if (hasBallLogs) confidence += 0.02;
    if (hasFieldingData) confidence += 0.02;

    // Match Length confidence adjustment (5 overs has smaller sample size than 20 overs)
    if (actualOvers <= 5) {
      confidence -= 0.04;
    } else if (actualOvers >= 20) {
      confidence += 0.02;
    }

    return Number(Math.max(0.40, Math.min(0.98, confidence)).toFixed(2));
  }

  // ==========================================
  // TIE-BREAKER LOGIC (Requirement #24)
  // ==========================================

  private static compareCandidates(a: UniversalMotmCandidate, b: UniversalMotmCandidate): number {
    const scoreDiff = b.finalScore - a.finalScore;
    if (Math.abs(scoreDiff) >= 0.05) {
      return scoreDiff;
    }

    // Tier 1: Raw Unrounded Base Score
    const baseDiff = b.baseScore - a.baseScore;
    if (Math.abs(baseDiff) >= 0.05) return baseDiff;

    // MoM fix round 2 (audit 2, F12b): the cricketing tiers now
    // decide BEFORE any alphabetical fallback — previously result
    // impact sat below pressure/phase/role tiers, so an exact tie
    // was effectively settled by name. Order: higher result impact
    // (the performance that decided the match), then higher
    // primary-discipline impact, then the legacy clutch tiers, and
    // only then the name — kept purely as the final determinism
    // guarantee (identical-stat fixtures tie through every
    // cricketing tier and still resolve stably, input-order
    // independent because the sort keys never depend on position).
    // Tier 2: Result Impact
    const resDiff = b.breakdown.resultImpact - a.breakdown.resultImpact;
    if (Math.abs(resDiff) >= 0.1) return resDiff;

    // Tier 3: Primary-Discipline Impact (the candidate's stronger
    // of batting / bowling contribution)
    const primaryA = Math.max(a.breakdown.battingImpact, a.breakdown.bowlingImpact);
    const primaryB = Math.max(b.breakdown.battingImpact, b.breakdown.bowlingImpact);
    const primaryDiff = primaryB - primaryA;
    if (Math.abs(primaryDiff) >= 0.1) return primaryDiff;

    // Tier 4: Pressure Impact
    const prsDiff = b.breakdown.pressureImpact - a.breakdown.pressureImpact;
    if (Math.abs(prsDiff) >= 0.1) return prsDiff;

    // Tier 5: Decisive-Phase Contribution (Death phase performance)
    if (b.details.deathOversImpact !== a.details.deathOversImpact) {
      return b.details.deathOversImpact ? 1 : -1;
    }

    // Tier 6: Multi-Discipline Contribution (All-rounder over single discipline)
    if (a.role === 'All-rounder' && b.role !== 'All-rounder') return -1;
    if (b.role === 'All-rounder' && a.role !== 'All-rounder') return 1;

    // Tier 7: Overall normalized efficiency
    const effA = a.details.strikeRateDiff + a.details.economyDiff;
    const effB = b.details.strikeRateDiff + b.details.economyDiff;
    const effDiff = effB - effA;
    if (Math.abs(effDiff) >= 0.01) return effDiff;

    // Final Tier: Deterministic tie-breaker by playerName and playerId
    return (
      (a.playerName || '').localeCompare(b.playerName || '') ||
      (a.playerId || '').localeCompare(b.playerId || '')
    );
  }

  // ==========================================
  // EXPLAINABLE AI REASON GENERATION (Requirement #22)
  // ==========================================

  private static generateAiReason(
    winner: UniversalMotmCandidate,
    runnerUp: UniversalMotmCandidate | undefined,
    benchmarks: MatchBenchmarks,
    winningTeam?: string,
    resultText?: string,
    options?: MotmOptions
  ): string {
    const isWinnerTeam = Boolean(winningTeam && teamNameKey(winner.team) === teamNameKey(winningTeam));
    const stats = winner.stats;
    const ov = benchmarks.actualOvers;

    const parts: string[] = [];

    // Format Context
    parts.push(`In this ${ov}-over match`);

    // Discipline Highlights
    if (winner.role === 'All-rounder' || (stats.runs > 0 && stats.wickets > 0)) {
      const ovStr = `${Math.floor(stats.ballsBowled / 6)}.${stats.ballsBowled % 6}`;
      parts.push(
        `${winner.playerName} delivered a decisive all-round performance with ${stats.runs} runs (${stats.balls}b, SR ${stats.strikeRate.toFixed(1)}) and ${stats.wickets}/${stats.bowlingRuns} in ${ovStr} overs.`
      );
    } else if (stats.wickets > 0) {
      const ovStr = `${Math.floor(stats.ballsBowled / 6)}.${stats.ballsBowled % 6}`;
      parts.push(
        `${winner.playerName} dismantled the opposition with a match-winning bowling spell of ${stats.wickets}/${stats.bowlingRuns} in ${ovStr} overs (Economy: ${stats.economy.toFixed(2)}).`
      );
    } else {
      const finishText = winner.details.isFinisherNotOut ? 'unbeaten ' : '';
      parts.push(
        `${winner.playerName} anchored the innings with a ${finishText}${stats.runs} runs off ${stats.balls} balls at a strike rate of ${stats.strikeRate.toFixed(1)} (${stats.fours}x4, ${stats.sixes}x6).`
      );
    }

    // Clutch/Pressure Context
    if (winner.details.isFinisherNotOut) {
      parts.push('Steered the chase to victory under high required rate pressure.');
    } else if (winner.details.crisisRecovery) {
      parts.push('Rescued the side from an early top-order collapse.');
    } else if (winner.details.deathOversImpact) {
      parts.push('Excelled in the high-leverage death overs phase.');
    }

    // Super Over mention — audit fix L9: only when the WINNER actually
    // appeared in the super over; the previous condition credited the
    // performance to any winner whenever a super over existed.
    const winnerInSuperOver = options?.superOver
      ? this.candidateAppearedInSuperOver(
          { name: winner.playerName, team: winner.team, stableId: winner.playerId },
          options.superOver
        )
      : winner.rawEvidence.some((e) => e.toLowerCase().includes('super over'));
    if (winnerInSuperOver) {
      parts.push('Delivered under maximum pressure in the decisive Super Over.');
    }

    // Result context
    if (isWinnerTeam) {
      parts.push(`Created the highest match impact leading ${winner.team} to victory.`);
    } else {
      parts.push(`Delivered an extraordinary solo performance for ${winner.team} that dominated the match impact.`);
    }

    // Runner-up distinction if close
    if (runnerUp && Math.abs(winner.finalScore - runnerUp.finalScore) < 5.0) {
      parts.push(`Edged out runner-up ${runnerUp.playerName} (${runnerUp.finalScore} pts) on decisive contextual clutch value.`);
    }

    return parts.join(' ');
  }

  // ==========================================
  // HELPER METHODS
  // ==========================================

  private static inferMatchOvers(firstInnings?: InningsData, secondInnings?: InningsData): number {
    const balls1 = firstInnings?.totalBalls || 0;
    const balls2 = secondInnings?.totalBalls || 0;
    const maxBalls = Math.max(balls1, balls2);

    if (maxBalls <= 0) return 20;

    const overs = Math.ceil(maxBalls / 6);
    if (overs <= 5) return 5;
    if (overs <= 6) return 6;
    if (overs <= 10) return 10;
    if (overs <= 15) return 15;
    if (overs <= 20) return 20;
    if (overs <= 50) return 50;
    return overs;
  }

  /**
   * MoM fix 2026-12-07 (audit D5): conservative fielder extraction
   * from free-text dismissals, used only when no structured source
   * names the fielder. Recognises the standard scorecard spellings:
   *   "run out (Duo One)" / "run out (Duo One / Duo Two)"
   *   "c Smith b Jones"  (caught)
   *   "st Smith b Jones" / "stumped Smith b Jones"
   * "c & b" (caught-and-bowled) yields no name here — the bowler is
   * the fielder, and that credit already arrives via structured
   * sources in app-native scorecards.
   */
  private static parseFielderFromDismissalText(text: string): string | undefined {
    const t = (text || '').trim();
    if (!t) return undefined;
    const runOut = t.match(/run\s*out\s*\(([^)]+)\)/i);
    if (runOut) {
      const name = runOut[1].trim();
      return name || undefined;
    }
    const caught = t.match(/^c\s+(?!&)(.+?)\s+b\s+\S/i);
    if (caught) {
      const name = caught[1].trim();
      return name || undefined;
    }
    const stumped = t.match(/^(?:st|stumped)\s+(.+?)\s+b\s+\S/i);
    if (stumped) {
      const name = stumped[1].trim();
      return name || undefined;
    }
    return undefined;
  }

  private static extractFieldingRecords(
    ...args: (InningsData | MotmOptions | undefined)[]
  ): {
    totalEvents: number;
    playerMap: Map<string, { name: string; team: string; catches: number; runOuts: number; stumpings: number }>;
  } {
    const map = new Map<string, { name: string; team: string; catches: number; runOuts: number; stumpings: number }>();
    let totalEvents = 0;

    const inningsList: InningsData[] = [];
    let options: MotmOptions | undefined;

    for (const arg of args) {
      if (!arg) continue;
      if ('totalRuns' in arg || 'players' in arg || 'bowlers' in arg) {
        inningsList.push(arg as InningsData);
      } else {
        options = arg as MotmOptions;
      }
    }

    const processInnings = (inn: InningsData) => {
      const fieldingTeam = inn.bowlingTeam;
      if (!fieldingTeam) return;

      // Track uniquely processed dismissals per batter in this innings to prevent double-counting across sources.
      // Phase 1 (Player ID): the dedupe key is the dismissed batter's
      // STABLE id when resolvable (`id:<playerId>`), else the cleaned
      // name as before — two same-named dismissed batters must not
      // suppress each other's fielding credit. Fielding CREDITS
      // themselves stay name-keyed (no fielder identity exists).
      const processedDismissedBatters = new Set<string>();
      const dedupeKeyFor = (stableId: string | undefined, nameKey: string): string =>
        stableId ? `id:${stableId}` : nameKey;
      // MoM fix round 2 (audit 2, F10): a fall-of-wicket's victim
      // identity must be derived CONSISTENTLY across sources, never
      // through the positional FallOfWicket.playerId. The old
      // resolution matched the record by positional id FIRST: when
      // stored ids were inconsistent (imports/legacy data — exactly
      // the datasets whose FoW ids are foreign), the row resolved
      // to a DIFFERENT player's stable id, missed the dedupe set,
      // and the same dismissal was credited twice (one catch became
      // two). Resolution is now by the FoW batter's cleaned NAME,
      // occurrence-aware: the n-th FoW row for a name maps to the
      // n-th player record with that name, so two same-named
      // dismissed batters still resolve to their own records.
      const recordsByName = new Map<string, Player[]>();
      for (const p of inn.players || []) {
        const key = playerNameKey(p.name);
        const list = recordsByName.get(key) || [];
        list.push(p);
        recordsByName.set(key, list);
      }
      const fowOccurrences = new Map<string, number>();
      const stableIdForFow = (f: { playerId?: string; player?: string }): string | undefined => {
        const nameKey = playerNameKey(f.player ?? '');
        if (!nameKey) return undefined;
        const occurrence = fowOccurrences.get(nameKey) || 0;
        fowOccurrences.set(nameKey, occurrence + 1);
        const records = recordsByName.get(nameKey) || [];
        const record = records[occurrence] ?? (occurrence === 0 ? undefined : records[records.length - 1]);
        return record?.playerId;
      };

      const addFieldingEvent = (rawFielder: string, dType?: DismissalType | string) => {
        if (!rawFielder) return;
        // Handle shared run-outs, e.g. "Smith / Jones" or "Smith & Jones"
        // (splitFielderCredit in formatters — shared with careerStats, BH6-28).
        const fielders = splitFielderCredit(rawFielder);
        for (const fName of fielders) {
          const key = `${teamNameKey(fieldingTeam)}:${playerNameKey(fName)}`;
          if (!map.has(key)) {
            map.set(key, { name: fName, team: fieldingTeam, catches: 0, runOuts: 0, stumpings: 0 });
          }
          const record = map.get(key)!;
          totalEvents++;

          const typeStr = dType || 'Caught';
          if (typeStr === 'Caught' || /caught/i.test(typeStr)) {
            record.catches++;
          } else if (typeStr === 'Run Out' || /run out/i.test(typeStr)) {
            record.runOuts++;
          } else if (typeStr === 'Stumped' || /stumped/i.test(typeStr)) {
            record.stumpings++;
          } else {
            record.catches++;
          }
        }
      };

      // MoM fix round 2 (audit 2, F10): pair each dismissed record
      // with its fall-of-wicket row by (batter name, occurrence) —
      // the n-th dismissed record of a name pairs with the n-th FoW
      // row of that name. The previous pairing preferred the
      // POSITIONAL id match, which is a trap in exactly the
      // inconsistent-id datasets F10 is about: a neighbouring
      // batter whose slot id had been stamped onto the wrong FoW
      // row borrowed THAT row's fielder, and the catch was credited
      // for his dismissal too (one catch became two). Occurrence
      // pairing also disambiguates two same-named dismissed batters
      // more reliably than either key alone. The positional match
      // survives only as a rename fallback: when the FoW row's
      // batter name matches NO dismissed record, the row cannot
      // belong to anyone else.
      const fowRowsByName = new Map<string, FallOfWicket[]>();
      for (const f of inn.fallOfWickets || []) {
        const key = playerNameKey(f.player);
        const list = fowRowsByName.get(key) || [];
        list.push(f);
        fowRowsByName.set(key, list);
      }
      const dismissedNameKeys = new Set(
        (inn.players || [])
          .filter((p) => p.isDismissed)
          .map((p) => playerNameKey(p.name))
      );
      const recordOccurrences = new Map<string, number>();

      // 1. Process individual player dismissal records in batting lineup
      for (const p of inn.players || []) {
        if (!p.isDismissed) continue;
        const bName = cleanPlayerName(p.name);
        const batterKey = p.playerId
          ? dedupeKeyFor(p.playerId, '')
          : bName
            ? playerNameKey(bName)
            : p.id;

        const nameKey = playerNameKey(bName);
        const occurrence = recordOccurrences.get(nameKey) || 0;
        recordOccurrences.set(nameKey, occurrence + 1);
        const nameRows = fowRowsByName.get(nameKey) || [];
        let matchingFow =
          nameRows[occurrence] ?? (occurrence === 0 ? undefined : nameRows[nameRows.length - 1]);
        if (!matchingFow && p.id) {
          const byId = (inn.fallOfWickets || []).find(
            (f) => !!f.playerId && f.playerId === p.id
          );
          if (
            byId &&
            !dismissedNameKeys.has(playerNameKey(byId.player))
          ) {
            matchingFow = byId;
          }
        }

        // MoM fix 2026-12-07 (audit D5): third fallback — a fielder
        // named ONLY in the dismissal text ("run out (Duo One)",
        // "c Smith b Jones") was silently dropped when neither the
        // player record nor the FoW row carried the name (imported /
        // legacy scorecards). Structured sources above always win.
        const fielder =
          p.fielderName ||
          matchingFow?.fielder ||
          (p.dismissalText ? this.parseFielderFromDismissalText(p.dismissalText) : undefined);
        const dType = p.dismissalType || matchingFow?.dismissalType || (p.dismissalText && /run out/i.test(p.dismissalText) ? 'Run Out' : p.dismissalText && (/stumped/i.test(p.dismissalText) || /^st\s/i.test(p.dismissalText.trim())) ? 'Stumped' : 'Caught');

        if (fielder) {
          addFieldingEvent(fielder, dType);
          if (batterKey) processedDismissedBatters.add(batterKey);
        }
      }

      // 2. Process fallOfWickets for dismissals not already captured via player records
      for (const fow of inn.fallOfWickets || []) {
        if (!fow.fielder) continue;
        const bName = cleanPlayerName(fow.player);
        const fowStableId = stableIdForFow(fow);
        const fowKey = fowStableId
          ? dedupeKeyFor(fowStableId, '')
          : bName
            ? playerNameKey(bName)
            : `wicket_${fow.wicket}`;

        // MoM fix round 2 (audit 2, F10): in the id-less universe
        // source 1 keyed the dismissal by NAME, so an FoW row whose
        // victim resolves to no stable id must also consult the
        // name key before crediting again.
        if (
          processedDismissedBatters.has(fowKey) ||
          (!fowStableId && bName && processedDismissedBatters.has(playerNameKey(bName)))
        ) {
          // Already recorded from player dismissal record
          continue;
        }

        addFieldingEvent(fow.fielder, fow.dismissalType);
        if (fowKey) processedDismissedBatters.add(fowKey);
      }

      // 3. Process domain events if provided and not already captured
      const events = options?.events || options?.match?.events;
      if (Array.isArray(events)) {
        for (const ev of events) {
          // Production Readiness 2026-12-16 (A7): normal balls
          // carry the fielder ONLY in payload.ballInput — the
          // top-level copy exists only after a historical edit.
          const evFielderName =
            ev.payload?.fielderName || ev.payload?.ballInput?.fielderName;
          const evIsWicket = ev.payload?.isWicket ?? ev.payload?.ballInput?.isWicket;
          const evDismissalType =
            ev.payload?.dismissalType || ev.payload?.ballInput?.dismissalType;
          if (ev.type === 'BALL_SCORED' && evIsWicket && evFielderName) {
            const evInnNum = ev.payload.inningsNumber ?? 1;
            if (evInnNum === inn.inningsNumber) {
              // The engine stamps the victim as `dismissedBatter`
              // (and the facer as `striker`); the older
              // `dismissedPlayer` / `strikerName` spellings are
              // read as fallbacks for imported logs.
              const dName = cleanPlayerName(
                ev.payload.dismissedBatter ||
                  ev.payload.dismissedPlayer ||
                  ev.payload.striker ||
                  ev.payload.strikerName
              );
              // Phase 1: a stamped payload dedupes on the dismissed
              // batter's stable id, matching sources 1–2.
              // Bug Hunt 6 BH6-27: an UNSTAMPED (legacy) payload
              // must land in the SAME key space — sources 1–2 key a
              // resolved batter by stable id, so keying the event
              // by name alone never collided and the catch was
              // counted twice (+25 phantom fielding points). Resolve
              // the victim by name against the innings' player
              // records and use the record's stable id when it has
              // one; only a victim no record can name falls back to
              // the name key, exactly as sources 1–2 do for
              // id-less records.
              let dKey: string;
              if (ev.payload.dismissedPlayerId) {
                dKey = dedupeKeyFor(ev.payload.dismissedPlayerId, '');
              } else {
                const record = dName
                  ? (inn.players || []).find(
                      (p) => playerNameKey(p.name) === playerNameKey(dName)
                    )
                  : undefined;
                dKey = record?.playerId
                  ? dedupeKeyFor(record.playerId, '')
                  : playerNameKey(dName);
              }
              if (dKey && !processedDismissedBatters.has(dKey)) {
                addFieldingEvent(evFielderName, evDismissalType);
                processedDismissedBatters.add(dKey);
              }
            }
          }
        }
      }
    };

    for (const inn of inningsList) {
      processInnings(inn);
    }

    return { totalEvents, playerMap: map };
  }

  private static mergePlayerBatting(existing?: Player, incoming?: Player): Player | undefined {
    if (!existing) return incoming ? { ...incoming } : undefined;
    if (!incoming) return existing;

    const mergedBowlersFaced = { ...(existing.bowlersFaced || {}) };
    for (const [bId, count] of Object.entries(incoming.bowlersFaced || {})) {
      mergedBowlersFaced[bId] = (mergedBowlersFaced[bId] || 0) + count;
    }

    const mergedRunsVsBowler = { ...(existing.runsVsBowler || {}) };
    for (const [bId, runs] of Object.entries(incoming.runsVsBowler || {})) {
      mergedRunsVsBowler[bId] = (mergedRunsVsBowler[bId] || 0) + runs;
    }

    return {
      ...existing,
      id: existing.id || incoming.id,
      playerId: existing.playerId || incoming.playerId,
      name: existing.name || incoming.name,
      runs: (existing.runs || 0) + (incoming.runs || 0),
      balls: (existing.balls || 0) + (incoming.balls || 0),
      fours: (existing.fours || 0) + (incoming.fours || 0),
      sixes: (existing.sixes || 0) + (incoming.sixes || 0),
      dotBalls: (existing.dotBalls || 0) + (incoming.dotBalls || 0),
      ballLog: [...(existing.ballLog || []), ...(incoming.ballLog || [])],
      bowlersFaced: mergedBowlersFaced,
      runsVsBowler: mergedRunsVsBowler,
      isDismissed: incoming.isDismissed ?? existing.isDismissed,
      dismissalType: incoming.dismissalType || existing.dismissalType,
      dismissalText: incoming.dismissalText || existing.dismissalText,
      fielderName: incoming.fielderName || existing.fielderName,
    };
  }

  private static mergePlayerBowling(existing?: Bowler, incoming?: Bowler): Bowler | undefined {
    if (!existing) return incoming ? { ...incoming } : undefined;
    if (!incoming) return existing;

    return {
      ...existing,
      id: existing.id || incoming.id,
      playerId: existing.playerId || incoming.playerId,
      name: existing.name || incoming.name,
      ballsBowled: (existing.ballsBowled || 0) + (incoming.ballsBowled || 0),
      maidens: (existing.maidens || 0) + (incoming.maidens || 0),
      runs: (existing.runs || 0) + (incoming.runs || 0),
      wickets: (existing.wickets || 0) + (incoming.wickets || 0),
      overHistory: [...(existing.overHistory || []), ...(incoming.overHistory || [])],
    };
  }
}
