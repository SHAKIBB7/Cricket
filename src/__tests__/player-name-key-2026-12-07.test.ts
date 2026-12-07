import { describe, expect, it } from 'vitest';
import { cleanPlayerName, playerNameKey } from '../domain/cricket/formatters';
import {
  aggregateCareers,
  findCareerPlayer,
  playerKeyForName,
  resolvePlayerKey,
} from '../features/players/careerStats';
import {
  buildPlayerIdentityIndex,
  findStableIdByNameVariant,
  indexHasNameVariant,
  playerRecordMatchesSelection,
} from '../domain/cricket/analytics/playerIdentityIndex';
import { matchupKeyBelongsToBowler } from '../domain/cricket/analytics/bowlerMatchup';
import { ManOfTheMatchEngine } from '../domain/cricket/analytics/ManOfTheMatchEngine';
import {
  normalizeTeamPlayers,
  reconcileSlotPlayerIds,
} from '../domain/teams/playerIdentity';
import type {
  Bowler,
  FallOfWicket,
  InningsData,
  MatchScorecard,
  Player,
} from '../domain/cricket/types';

/**
 * Player-name identity fix, 2026-12-07 (TAIMUR's report: "TAIMUR" and
 * "taimur" were treated as different players).
 *
 * ONE canonical key — playerNameKey (src/domain/cricket/formatters.ts)
 * — now backs every player-identity comparison and grouping in the
 * app: careers, the analytics identity index, MoM candidates, squad
 * identity, matchup keys, MVP/NRR keying and the UI pickers. Display
 * names are never mutated; stable playerIds remain the primary
 * identity; healing is READ-TIME ONLY (stored records untouched).
 *
 * Headline before/after: before this fix, playerKeyForName minted
 * 'n_TAIMUR', 'n_taimur' and 'n_Taimur%20' — three separate careers
 * for one person. After: one key, one career.
 */

// ── Fixture builders (mirror the motm-fix suite's pattern) ───────

function player(overrides: Partial<Player>): Player {
  return {
    id: overrides.id || 'p_x',
    playerId: overrides.playerId,
    name: overrides.name || 'Test Player',
    battingHand: 'Right-hand Batsman',
    battingPosition: overrides.battingPosition || '1',
    runs: overrides.runs ?? 0,
    balls: overrides.balls ?? 0,
    fours: overrides.fours ?? 0,
    sixes: overrides.sixes ?? 0,
    dotBalls: overrides.dotBalls ?? 0,
    ballLog: overrides.ballLog || [],
    bowlersFaced: overrides.bowlersFaced || {},
    runsVsBowler: overrides.runsVsBowler || {},
    isDismissed: overrides.isDismissed ?? false,
    dismissalType: overrides.dismissalType,
    dismissalText: overrides.dismissalText,
    fielderName: overrides.fielderName,
  };
}

function bowler(overrides: Partial<Bowler>): Bowler {
  return {
    id: overrides.id || 'b_x',
    playerId: overrides.playerId,
    name: overrides.name || 'Test Bowler',
    ballsBowled: overrides.ballsBowled ?? 0,
    maidens: overrides.maidens ?? 0,
    runs: overrides.runs ?? 0,
    wickets: overrides.wickets ?? 0,
    overHistory: overrides.overHistory || [],
  };
}

function innings(overrides: Partial<InningsData>): InningsData {
  return {
    inningsNumber: overrides.inningsNumber || 1,
    team: overrides.team || 'Tigers',
    bowlingTeam: overrides.bowlingTeam || 'Lions',
    totalRuns: overrides.totalRuns ?? 0,
    totalWickets: overrides.totalWickets ?? 0,
    totalBalls: overrides.totalBalls ?? 0,
    oversString: overrides.oversString || '0.0',
    wideRuns: 0,
    nbRuns: 0,
    byeRuns: 0,
    lbRuns: 0,
    penaltyRuns: 0,
    penaltyRunsAgainst: 0,
    players: overrides.players || [],
    bowlers: overrides.bowlers || [],
    fallOfWickets: overrides.fallOfWickets || [],
    pastPartnerships: [],
    currentPartnership: {
      batter1Name: '',
      batter2Name: '',
      runs: 0,
      balls: 0,
    } as unknown as InningsData['currentPartnership'],
    thisOverLog: overrides.thisOverLog || [],
    strikerIdx: 0,
    nonStrikerIdx: 1,
    currentBowlerIdx: 0,
    nextPlayerIdx: 2,
    lastCompletedOverBowlerIdx: -1,
    isOverComplete: false,
    isFreeHit: false,
  };
}

function scorecard(overrides: Record<string, unknown>): MatchScorecard {
  return {
    teamA: 'Tigers',
    teamB: 'Lions',
    status: 'COMPLETED',
    updatedAt: '2026-01-01T00:00:00Z',
    advancedSettings: { wideRun: 1, noBallRun: 1 },
    ...overrides,
  } as unknown as MatchScorecard;
}

// ── 1. The canonical key itself ──────────────────────────────────

describe('playerNameKey — the canonical identity key', () => {
  it('folds case variants to one key', () => {
    expect(playerNameKey('TAIMUR')).toBe('taimur');
    expect(playerNameKey('taimur')).toBe('taimur');
    expect(playerNameKey('Taimur')).toBe('taimur');
    expect(playerNameKey('tAiMuR')).toBe('taimur');
  });

  it('trims and collapses internal whitespace runs', () => {
    expect(playerNameKey('Taimur ')).toBe('taimur');
    expect(playerNameKey('  Taimur')).toBe('taimur');
    expect(playerNameKey('Md  Taimur')).toBe('md taimur');
    expect(playerNameKey('Md\tTaimur\nKhan')).toBe('md taimur khan');
  });

  it('inherits cleanPlayerName semantics (not-out star, role parentheticals)', () => {
    expect(playerNameKey('Taimur*')).toBe('taimur');
    expect(playerNameKey('Taimur (c)')).toBe('taimur');
    expect(playerNameKey('Taimur (wk)')).toBe('taimur');
    // Batting-position tags are part of the cleaned name and stay.
    expect(playerNameKey('TAIMUR (No. 3)')).toBe('taimur (no. 3)');
  });

  it('applies Unicode NFKC (full-width and ligature spellings unify)', () => {
    expect(playerNameKey('ＴＡＩＭＵＲ')).toBe('taimur');
    expect(playerNameKey('Raﬁq')).toBe('rafiq');
  });

  it('is total: null / undefined / blank all map to the empty key', () => {
    expect(playerNameKey(null)).toBe('');
    expect(playerNameKey(undefined)).toBe('');
    expect(playerNameKey('')).toBe('');
    expect(playerNameKey('   ')).toBe('');
  });

  it('is idempotent over a corpus of messy spellings', () => {
    const corpus = [
      'TAIMUR',
      ' taimur ',
      'Md  Taimur',
      'Taimur*',
      'TAIMUR (No. 3)',
      'ＴＡＩＭＵＲ',
      'তৈমুর',
      'মোঃ  তৈমুর',
      '',
    ];
    for (const name of corpus) {
      expect(playerNameKey(playerNameKey(name))).toBe(playerNameKey(name));
    }
  });

  it('passes Bengali-script names through unchanged apart from whitespace', () => {
    // Bengali has no letter case: the key must not alter the script.
    expect(playerNameKey('তৈমুর')).toBe('তৈমুর');
    expect(playerNameKey('মোঃ  তৈমুর')).toBe('মোঃ তৈমুর');
    expect(playerNameKey('তৈমুর ')).toBe(playerNameKey('তৈমুর'));
  });

  it('never mutates the display name', () => {
    // The key is a derived comparison value; the cleaned display
    // spelling is a separate, untouched value.
    expect(cleanPlayerName('TAIMUR')).toBe('TAIMUR');
    expect(cleanPlayerName('Md  Taimur')).toBe('Md  Taimur');
    const record = { name: 'TAIMUR' };
    void playerNameKey(record.name);
    expect(record.name).toBe('TAIMUR');
  });
});

// ── 2. Headline: careers merge case variants at read time ────────

// Match 1: "TAIMUR" bats (50), "taimur" bowls for the same team (2 wkts).
const careerMatch1 = scorecard({
  id: 'nk_m1',
  createdAt: '2026-02-01T10:00:00Z',
  result: 'Tigers won by 10 runs',
  firstInnings: innings({
    inningsNumber: 1,
    team: 'Tigers',
    bowlingTeam: 'Lions',
    totalRuns: 120,
    totalWickets: 3,
    totalBalls: 120,
    players: [
      player({ id: 'p1', name: 'TAIMUR', runs: 50, balls: 30, fours: 5, isDismissed: true, dismissalType: 'Bowled' }),
      player({ id: 'p2', name: 'Partner', battingPosition: '2', runs: 40, balls: 35 }),
    ],
    bowlers: [bowler({ id: 'b1', name: 'Lions Bowl', ballsBowled: 24, runs: 30, wickets: 1 })],
  }),
  secondInnings: innings({
    inningsNumber: 2,
    team: 'Lions',
    bowlingTeam: 'Tigers',
    totalRuns: 110,
    totalWickets: 6,
    totalBalls: 120,
    players: [
      player({ id: 'p3', name: 'Lions Bat', runs: 45, balls: 30, isDismissed: true, dismissalType: 'Caught' }),
    ],
    bowlers: [
      bowler({ id: 'b2', name: 'taimur', ballsBowled: 24, runs: 20, wickets: 2 }),
      bowler({ id: 'b3', name: 'Partner', ballsBowled: 24, runs: 30, wickets: 1 }),
    ],
  }),
});

// Match 2: "taimur" bats again (30) and fields as "TAIMUR" (a catch).
const careerMatch2 = scorecard({
  id: 'nk_m2',
  createdAt: '2026-02-02T10:00:00Z',
  result: 'Tigers won by 5 runs',
  firstInnings: innings({
    inningsNumber: 1,
    team: 'Tigers',
    bowlingTeam: 'Lions',
    totalRuns: 100,
    totalWickets: 4,
    totalBalls: 120,
    players: [
      player({ id: 'p4', name: 'taimur', runs: 30, balls: 20, fours: 3, isDismissed: true, dismissalType: 'Caught' }),
      player({ id: 'p5', name: 'Partner', battingPosition: '2', runs: 35, balls: 30 }),
    ],
    bowlers: [bowler({ id: 'b4', name: 'Lions Bowl', ballsBowled: 24, runs: 25, wickets: 2 })],
    fallOfWickets: [
      { score: 40, wicket: 1, over: '5.2', player: 'taimur', dismissal: 'c Lions Fielder b Lions Bowl', dismissalType: 'Caught', fielder: 'Lions Fielder', bowler: 'Lions Bowl' } as FallOfWicket,
    ],
  }),
  secondInnings: innings({
    inningsNumber: 2,
    team: 'Lions',
    bowlingTeam: 'Tigers',
    totalRuns: 95,
    totalWickets: 7,
    totalBalls: 120,
    players: [
      player({ id: 'p6', name: 'Lions Bat', runs: 30, balls: 25, isDismissed: true, dismissalType: 'Caught' }),
    ],
    bowlers: [bowler({ id: 'b5', name: 'Partner', ballsBowled: 24, runs: 22, wickets: 3 })],
    fallOfWickets: [
      { score: 30, wicket: 1, over: '4.3', player: 'Lions Bat', dismissal: 'c TAIMUR b Partner', dismissalType: 'Caught', fielder: 'TAIMUR', bowler: 'Partner' } as FallOfWicket,
    ],
  }),
});

describe('careers — case variants heal into ONE career at read time', () => {
  it('mints ONE name key for every case/spacing variant (was three keys)', () => {
    const keys = new Set([
      playerKeyForName('TAIMUR'),
      playerKeyForName('taimur'),
      playerKeyForName('Taimur '),
      playerKeyForName('TAIMUR (c)'),
    ]);
    expect(keys.size).toBe(1);
    expect(playerKeyForName('TAIMUR')).toBe('n_taimur');
  });

  it('aggregates batting + bowling + fielding variants into a single career', () => {
    const careers = aggregateCareers([careerMatch1, careerMatch2]);
    const taimurCareers = careers.filter((c) => playerNameKey(c.name) === 'taimur');
    expect(taimurCareers).toHaveLength(1);
    const career = taimurCareers[0];
    expect(career.key).toBe(playerKeyForName('TAIMUR'));
    expect(career.matchesPlayed).toBe(2);
    expect(career.batting.runs).toBe(80); // 50 as "TAIMUR" + 30 as "taimur"
    expect(career.bowling.wickets).toBe(2); // bowled as "taimur"
    expect(career.fielding.catches).toBe(1); // caught as "TAIMUR"
    // Both display spellings are remembered as variants of one person.
    expect(career.nameVariants).toEqual(expect.arrayContaining(['TAIMUR', 'taimur']));
  });

  it('finds the merged career from any variant spelling or legacy key', () => {
    const careers = aggregateCareers([careerMatch1, careerMatch2]);
    const byUpper = findCareerPlayer(careers, playerKeyForName('TAIMUR'));
    const byLower = findCareerPlayer(careers, playerKeyForName('taimur'));
    expect(byUpper).toBeTruthy();
    expect(byUpper).toBe(byLower);
    // A pre-fix key minted from the raw spelling still resolves.
    const legacy = findCareerPlayer(careers, 'n_TAIMUR');
    expect(legacy?.key).toBe(byUpper?.key);
  });

  it('leaves the stored records byte-identical (read-time healing only)', () => {
    aggregateCareers([careerMatch1, careerMatch2]);
    expect(careerMatch1.firstInnings?.players[0].name).toBe('TAIMUR');
    expect(careerMatch1.secondInnings?.bowlers[0].name).toBe('taimur');
    expect(careerMatch2.firstInnings?.players[0].name).toBe('taimur');
    expect(careerMatch2.secondInnings?.fallOfWickets[0].fielder).toBe('TAIMUR');
  });

  it('merges internal-whitespace variants too ("Md  Taimur" = "Md Taimur")', () => {
    const mA = scorecard({
      id: 'nk_ws1',
      createdAt: '2026-02-03T10:00:00Z',
      firstInnings: innings({
        players: [player({ id: 'w1', name: 'Md  Taimur', runs: 10, balls: 8 })],
      }),
    });
    const mB = scorecard({
      id: 'nk_ws2',
      createdAt: '2026-02-04T10:00:00Z',
      firstInnings: innings({
        players: [player({ id: 'w2', name: 'Md Taimur', runs: 20, balls: 12 })],
      }),
    });
    const careers = aggregateCareers([mA, mB]);
    const merged = careers.filter((c) => playerNameKey(c.name) === 'md taimur');
    expect(merged).toHaveLength(1);
    expect(merged[0].batting.runs).toBe(30);
    expect(merged[0].matchesPlayed).toBe(2);
  });
});

// ── 3. No over-merge: distinct stable ids stay distinct ──────────

describe('no over-merge — different stable ids with the same folded name', () => {
  const twoRahims = scorecard({
    id: 'nk_ids',
    createdAt: '2026-02-05T10:00:00Z',
    firstInnings: innings({
      inningsNumber: 1,
      team: 'Tigers',
      bowlingTeam: 'Lions',
      players: [
        player({ id: 'r1', playerId: 'pl_rahim_a', name: 'Rahim', runs: 40, balls: 25 }),
      ],
      bowlers: [bowler({ id: 'rb1', name: 'Lions Bowl', ballsBowled: 24, runs: 30 })],
    }),
    secondInnings: innings({
      inningsNumber: 2,
      team: 'Lions',
      bowlingTeam: 'Tigers',
      players: [
        player({ id: 'r2', playerId: 'pl_rahim_b', name: 'RAHIM', runs: 15, balls: 10 }),
      ],
      bowlers: [bowler({ id: 'rb2', name: 'Tigers Bowl', ballsBowled: 24, runs: 20 })],
    }),
  });

  it('keeps two careers, keyed by their own stable ids', () => {
    const careers = aggregateCareers([twoRahims]);
    const rahims = careers.filter((c) => playerNameKey(c.name) === 'rahim');
    expect(rahims).toHaveLength(2);
    const byId = new Map(rahims.map((c) => [c.key, c]));
    expect(byId.get('pl_rahim_a')?.batting.runs).toBe(40);
    expect(byId.get('pl_rahim_b')?.batting.runs).toBe(15);
  });

  it('keeps each id’s variant set separate in the identity index', () => {
    const index = buildPlayerIdentityIndex([twoRahims]);
    expect(indexHasNameVariant(index, 'pl_rahim_a', 'RAHIM')).toBe(true);
    expect(indexHasNameVariant(index, 'pl_rahim_b', 'rahim')).toBe(true);
    // No leakage: neither id knows the OTHER person's unrelated names.
    expect(indexHasNameVariant(index, 'pl_rahim_a', 'Karim')).toBe(false);
    expect(indexHasNameVariant(index, 'pl_rahim_b', 'Karim')).toBe(false);
  });
});

// ── 4. Identity index: case variants unify name-keyed surfaces ───

describe('playerIdentityIndex — unification by case variant', () => {
  const idMatch = scorecard({
    id: 'nk_idx',
    createdAt: '2026-02-06T10:00:00Z',
    firstInnings: innings({
      players: [
        player({ id: 'i1', playerId: 'pl_taimur', name: 'TAIMUR', runs: 60, balls: 40 }),
        player({ id: 'i2', name: 'Imran', battingPosition: '2', runs: 10, balls: 8, bowlersFaced: { TAIMUR: 12 } }),
      ],
      bowlers: [bowler({ id: 'i3', name: 'Lions Bowl', ballsBowled: 24, runs: 30 })],
    }),
    secondInnings: innings({
      inningsNumber: 2,
      team: 'Lions',
      bowlingTeam: 'Tigers',
      bowlers: [bowler({ id: 'i4', playerId: 'pl_taimur', name: 'TAIMUR', ballsBowled: 24, runs: 25, wickets: 1 })],
    }),
  });
  const index = buildPlayerIdentityIndex([idMatch]);

  it('matches a selection against a case-variant record of the same id', () => {
    expect(
      playerRecordMatchesSelection(index, { name: 'Taimur', playerId: 'pl_taimur' }, 'taimur')
    ).toBe(true);
    expect(
      playerRecordMatchesSelection(index, { name: 'TAIMUR', playerId: 'pl_taimur' }, 'Taimur ')
    ).toBe(true);
  });

  it('matches id-less records by folded key directly', () => {
    expect(playerRecordMatchesSelection(index, { name: 'taimur' }, 'TAIMUR')).toBe(true);
    expect(playerRecordMatchesSelection(index, { name: 'Imran' }, 'TAIMUR')).toBe(false);
  });

  it('resolves a case-variant name back to the stable id', () => {
    expect(findStableIdByNameVariant(index, 'taimur')).toBe('pl_taimur');
    expect(resolvePlayerKey([idMatch], 'taimur')).toBe('pl_taimur');
    expect(resolvePlayerKey([idMatch], ' Taimur ')).toBe('pl_taimur');
  });

  it('attributes stored matchup keys across case variants', () => {
    // The stored bowlersFaced map is keyed by the spelling at record
    // time ("TAIMUR"); a lowercase selection still owns the key.
    expect(matchupKeyBelongsToBowler('TAIMUR', 'taimur', index)).toBe(true);
    expect(matchupKeyBelongsToBowler('Imran', 'taimur', index)).toBe(false);
  });
});

// ── 5. MoM: one person, three spellings, ONE candidate ───────────

describe('ManOfTheMatchEngine — case variants unify into one candidate', () => {
  const inn1 = innings({
    inningsNumber: 1,
    team: 'Team A',
    bowlingTeam: 'Team B',
    totalRuns: 160,
    totalWickets: 5,
    totalBalls: 120,
    players: [
      player({ id: 'mt1', name: 'TAIMUR', runs: 60, balls: 40, fours: 6, isDismissed: true, dismissalType: 'Caught' }),
      player({ id: 'mt2', name: 'A Two', battingPosition: '2', runs: 30, balls: 25, isDismissed: true }),
      player({ id: 'mt3', name: 'A Three', battingPosition: '3', runs: 25, balls: 20, isDismissed: true }),
      player({ id: 'mt4', name: 'A Four', battingPosition: '4', runs: 20, balls: 18, isDismissed: true }),
      player({ id: 'mt5', name: 'A Five', battingPosition: '5', runs: 15, balls: 12, isDismissed: true }),
    ],
    bowlers: [
      bowler({ id: 'mb1', name: 'B Bowl1', ballsBowled: 24, runs: 38, wickets: 2 }),
      bowler({ id: 'mb2', name: 'B Bowl2', ballsBowled: 24, runs: 42, wickets: 2 }),
      bowler({ id: 'mb3', name: 'B Bowl3', ballsBowled: 24, runs: 40, wickets: 1 }),
      bowler({ id: 'mb4', name: 'B Bowl4', ballsBowled: 24, runs: 40, wickets: 0 }),
    ],
    fallOfWickets: [
      { score: 70, wicket: 1, over: '8.2', player: 'TAIMUR', dismissal: 'c B Fielder b B Bowl1', dismissalType: 'Caught', fielder: 'B Fielder', bowler: 'B Bowl1' } as FallOfWicket,
    ],
  });
  const inn2 = innings({
    inningsNumber: 2,
    team: 'Team B',
    bowlingTeam: 'Team A',
    totalRuns: 150,
    totalWickets: 8,
    totalBalls: 120,
    players: [
      player({ id: 'mu1', name: 'B One', runs: 45, balls: 30, isDismissed: true, dismissalType: 'Caught', dismissalText: 'c taimur b A Bowl' }),
      player({ id: 'mu2', name: 'B Two', battingPosition: '2', runs: 35, balls: 28, isDismissed: true }),
      player({ id: 'mu3', name: 'B Three', battingPosition: '3', runs: 30, balls: 24, isDismissed: true }),
      player({ id: 'mu4', name: 'B Four', battingPosition: '4', runs: 22, balls: 20, isDismissed: true }),
    ],
    bowlers: [
      bowler({ id: 'mv1', name: 'taimur', ballsBowled: 24, runs: 28, wickets: 2 }),
      bowler({ id: 'mv2', name: 'A Bowl', ballsBowled: 24, runs: 35, wickets: 2 }),
      bowler({ id: 'mv3', name: 'A Bowl2', ballsBowled: 24, runs: 40, wickets: 2 }),
      bowler({ id: 'mv4', name: 'A Bowl3', ballsBowled: 24, runs: 47, wickets: 2 }),
    ],
    fallOfWickets: [
      { score: 50, wicket: 1, over: '6.4', player: 'B One', dismissal: 'c taimur b A Bowl', dismissalType: 'Caught', fielder: 'taimur', bowler: 'A Bowl' } as FallOfWicket,
    ],
  });

  it('produces ONE candidate carrying batting + bowling + fielding credit', () => {
    const result = ManOfTheMatchEngine.evaluateMatch(inn1, inn2, {
      totalOvers: 20,
      winner: 'Team A',
    });
    expect(result).toBeTruthy();
    const taimurs = (result!.allCandidates || []).filter(
      (c) => playerNameKey(c.playerName) === 'taimur'
    );
    expect(taimurs).toHaveLength(1);
    const candidate = taimurs[0];
    expect(candidate.team).toBe('Team A');
    expect(candidate.stats.runs).toBe(60); // batted as "TAIMUR"
    expect(candidate.stats.wickets).toBe(2); // bowled as "taimur"
    expect(candidate.stats.catches).toBe(1); // caught as "taimur"
    expect(candidate.breakdown.battingImpact).toBeGreaterThan(0);
    expect(candidate.breakdown.bowlingImpact).toBeGreaterThan(0);
    expect(candidate.breakdown.fieldingImpact).toBeGreaterThan(0);
    expect(candidate.role).toBe('All-rounder');
    // Display name is a real recorded spelling, never the folded key.
    expect(['TAIMUR', 'taimur']).toContain(candidate.playerName);
  });
});

// ── 6. Squad seams: normalize + reconcile keep the id ────────────

describe('squad identity seams — case-variant spellings keep the stable id', () => {
  it('normalizeTeamPlayers preserves the id when only the case differs', () => {
    const existing = [{ id: 'pl_taimur', name: 'TAIMUR' }];
    const out = normalizeTeamPlayers(['taimur'], existing);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe('pl_taimur');
    expect(out[0].name).toBe('taimur'); // display follows the latest entry
  });

  it('reconcileSlotPlayerIds treats a case-only edit as the same slot', () => {
    const previous = [{ id: 'pl_taimur', name: 'TAIMUR' }];
    const out = reconcileSlotPlayerIds(previous, ['Taimur']);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe('pl_taimur');
  });

  it('does not merge two DIFFERENT ids that share a folded name', () => {
    const existing = [
      { id: 'pl_rahim_a', name: 'Rahim' },
      { id: 'pl_rahim_b', name: 'RAHIM' },
    ];
    const out = normalizeTeamPlayers(['Rahim', 'RAHIM'], existing);
    expect(out.map((p) => p.id).sort()).toEqual(['pl_rahim_a', 'pl_rahim_b']);
  });
});
