/**
 * Production Readiness 2026-12-16 (C): deep normalization of a
 * raw live_matches document on the VIEWER side.
 *
 * Firestore rules validate only top-level shape, so a forged or
 * half-written public doc could carry innings: [null], a feed of
 * 100k items, string-typed runs, or 500-char team names — every
 * viewer (Home list, tournament hub, broadcast page) dereferenced
 * it raw and blanked or janked. Tournaments already had this
 * treatment (normalizeLiveTournament, Bug Hunt 8 T1); live
 * matches only clamped updatedAtMs.
 *
 * Caps mirror the publisher (buildLiveSnapshot): feed 400,
 * current feed 30, recent balls 10, points table 20, team 80,
 * venue/tournament 120, toss 200, format 40, status/result 300.
 * Nested caps are generous multiples of any real match (30
 * batting lines, 60 overs) so a genuine document passes through
 * unchanged in substance.
 */
import type {
  LiveBatterLine,
  LiveBowlerLine,
  LiveFeedItem,
  LiveInningsSummary,
  LiveMatchDocument,
  LiveOverSummary,
} from './types';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.slice(0, max) : '';
const optStr = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v ? v.slice(0, max) : undefined;
const num = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : 0;
const optNum = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
const arr = (v: unknown, max: number): unknown[] =>
  Array.isArray(v) ? v.slice(0, max) : [];

function normBatter(v: unknown): LiveBatterLine | null {
  if (!isRecord(v)) return null;
  return {
    name: str(v.name, 80),
    playerId: optStr(v.playerId, 120),
    runs: num(v.runs),
    balls: num(v.balls),
    fours: num(v.fours),
    sixes: num(v.sixes),
    sr: num(v.sr),
    out: v.out === true,
    dismissalText: optStr(v.dismissalText, 200),
  };
}

function normBowler(v: unknown): LiveBowlerLine | null {
  if (!isRecord(v)) return null;
  return {
    name: str(v.name, 80),
    playerId: optStr(v.playerId, 120),
    oversText: str(v.oversText, 20),
    ballsBowled: num(v.ballsBowled),
    maidens: num(v.maidens),
    runs: num(v.runs),
    wickets: num(v.wickets),
    econ: num(v.econ),
  };
}

function normFeed(v: unknown, max: number): LiveFeedItem[] {
  return arr(v, max)
    .filter(isRecord)
    .map((f) => ({
      overText: str(f.overText, 20),
      text: str(f.text, 300),
      kind:
        f.kind === 'wicket' || f.kind === 'six' || f.kind === 'four'
          ? f.kind
          : ('normal' as const),
      ts: num(f.ts),
      commentaryEn: optStr(f.commentaryEn, 500),
      commentaryBn: optStr(f.commentaryBn, 500),
      commentaryKind:
        typeof f.commentaryKind === 'string'
          ? (f.commentaryKind.slice(0, 20) as LiveFeedItem['commentaryKind'])
          : undefined,
      commentaryOverEndEn: optStr(f.commentaryOverEndEn, 500),
      commentaryOverEndBn: optStr(f.commentaryOverEndBn, 500),
    }));
}

function normOvers(v: unknown): LiveOverSummary[] {
  return arr(v, 60)
    .filter(isRecord)
    .map((o) => ({
      over: num(o.over),
      runs: num(o.runs),
      wickets: num(o.wickets),
      balls: arr(o.balls, 20)
        .filter((b): b is string => typeof b === 'string')
        .map((b) => b.slice(0, 10)),
      bowler:
        o.bowler === null ? null : optStr(o.bowler, 80) ?? null,
    }));
}

function normInnings(v: unknown): LiveInningsSummary | null {
  if (!isRecord(v)) return null;
  const extras = isRecord(v.extras) ? v.extras : {};
  const numArr = (x: unknown, max: number): number[] =>
    arr(x, max).map((n) => num(n));
  return {
    inningsNumber: num(v.inningsNumber),
    team: str(v.team, 80),
    bowlingTeam: str(v.bowlingTeam, 80),
    runs: num(v.runs),
    wickets: num(v.wickets),
    oversText: str(v.oversText, 20),
    ballsBowled: num(v.ballsBowled),
    batting: arr(v.batting, 30)
      .map(normBatter)
      .filter((b): b is LiveBatterLine => b !== null),
    bowling: arr(v.bowling, 30)
      .map(normBowler)
      .filter((b): b is LiveBowlerLine => b !== null),
    extras: {
      total: num(extras.total),
      wides: num(extras.wides),
      noBalls: num(extras.noBalls),
      byes: num(extras.byes),
      legByes: num(extras.legByes),
      penalties: num(extras.penalties),
    },
    fallOfWickets: arr(v.fallOfWickets, 20)
      .filter(isRecord)
      .map((f) => ({
        score: num(f.score),
        wicket: num(f.wicket),
        overText: str(f.overText, 20),
        player: str(f.player, 80),
        playerId: optStr(f.playerId, 120),
      })),
    partnerships: arr(v.partnerships, 20)
      .filter(isRecord)
      .map((p) => ({
        batter1: str(p.batter1, 80),
        batter2: str(p.batter2, 80),
        batter1Id: optStr(p.batter1Id, 120),
        batter2Id: optStr(p.batter2Id, 120),
        runs: num(p.runs),
        balls: num(p.balls),
        active: p.active === true,
      })),
    yetToBat: arr(v.yetToBat, 30)
      .filter((n): n is string => typeof n === 'string')
      .map((n) => n.slice(0, 80)),
    feed: normFeed(v.feed, 400),
    overs: normOvers(v.overs),
    winPctByOver: Array.isArray(v.winPctByOver)
      ? numArr(v.winPctByOver, 60)
      : null,
    batterOvers: Array.isArray(v.batterOvers)
      ? arr(v.batterOvers, 30)
          .filter(isRecord)
          .map((b) => ({
            name: str(b.name, 80),
            playerId: optStr(b.playerId, 120),
            runsByOver: numArr(b.runsByOver, 60),
          }))
      : null,
    keyMoments: Array.isArray(v.keyMoments)
      ? arr(v.keyMoments, 100)
          .filter(isRecord)
          .map((k) => ({
            overText: str(k.overText, 20),
            kind: (typeof k.kind === 'string'
              ? k.kind.slice(0, 20)
              : 'other') as LiveInningsSummary['keyMoments'] extends
              | { kind: infer K }[]
              | null
              ? K
              : never,
            text: str(k.text, 300),
          }))
      : null,
    wagon: Array.isArray(v.wagon)
      ? arr(v.wagon, 30)
          .filter(isRecord)
          .map((w) => ({
            name: str(w.name, 80),
            playerId: optStr(w.playerId, 120),
            runsByZone: numArr(w.runsByZone, 8),
            shotsByZone: numArr(w.shotsByZone, 8),
            shots: num(w.shots),
          }))
      : v.wagon === null
        ? null
        : undefined,
  };
}

export function normalizeLiveMatch(
  doc: LiveMatchDocument,
  nowMs: number,
): LiveMatchDocument | null {
  if (!isRecord(doc)) return null;
  const d = doc as unknown as Record<string, unknown>;
  const squads = isRecord(d.squads)
    ? {
        teamA: arr(d.squads.teamA, 30)
          .filter((n): n is string => typeof n === 'string')
          .map((n) => n.slice(0, 80)),
        teamB: arr(d.squads.teamB, 30)
          .filter((n): n is string => typeof n === 'string')
          .map((n) => n.slice(0, 80)),
      }
    : null;
  const current = isRecord(d.current)
    ? {
        battingTeam: str(d.current.battingTeam, 80),
        bowlingTeam: str(d.current.bowlingTeam, 80),
        runs: num(d.current.runs),
        wickets: num(d.current.wickets),
        oversText: str(d.current.oversText, 20),
        ballsBowled: num(d.current.ballsBowled),
        target: optNum(d.current.target),
        totalOvers:
          typeof d.current.totalOvers === 'number' &&
          Number.isFinite(d.current.totalOvers)
            ? d.current.totalOvers
            : undefined,
        crr: num(d.current.crr),
        reqRate: optNum(d.current.reqRate),
        runsNeeded: optNum(d.current.runsNeeded),
        ballsLeft: optNum(d.current.ballsLeft),
        striker: normBatter(d.current.striker),
        nonStriker: normBatter(d.current.nonStriker),
        bowler: normBowler(d.current.bowler),
        strikerPlayerId: optStr(d.current.strikerPlayerId, 120),
        nonStrikerPlayerId: optStr(d.current.nonStrikerPlayerId, 120),
        bowlerPlayerId: optStr(d.current.bowlerPlayerId, 120),
        recentBalls: arr(d.current.recentBalls, 10)
          .filter((b): b is string => typeof b === 'string')
          .map((b) => b.slice(0, 10)),
        feed: normFeed(d.current.feed, 30),
        overs: normOvers(d.current.overs),
        winPct: optNum(d.current.winPct),
      }
    : null;
  return {
    schemaVersion: 2,
    matchId: str(d.matchId, 120),
    status: d.status === 'completed' ? 'completed' : 'live',
    teamA: str(d.teamA, 80),
    teamB: str(d.teamB, 80),
    tournamentName:
      d.tournamentName === null ? null : optStr(d.tournamentName, 120) ?? null,
    venue: d.venue === null ? null : optStr(d.venue, 120) ?? null,
    squads,
    pointsTable: Array.isArray(d.pointsTable)
      ? arr(d.pointsTable, 20)
          .filter(isRecord)
          .map((r) => ({
            team: str(r.team, 80),
            played: num(r.played),
            won: num(r.won),
            lost: num(r.lost),
            tied: num(r.tied),
            points: num(r.points),
            nrr: num(r.nrr),
          }))
      : null,
    formatLabel: str(d.formatLabel, 40),
    tossText: d.tossText === null ? null : optStr(d.tossText, 200) ?? null,
    innings: arr(d.innings, 4)
      .map(normInnings)
      .filter((i): i is LiveInningsSummary => i !== null),
    current,
    statusLine: str(d.statusLine, 300),
    resultText:
      d.resultText === null ? null : optStr(d.resultText, 300) ?? null,
    startedAt: str(d.startedAt, 40),
    ownerUid: str(d.ownerUid, 120),
    // D-M1: a forged future timestamp must not pin the doc atop
    // the list or defeat staleness age-out.
    updatedAtMs: Math.min(num(d.updatedAtMs), nowMs),
  };
}
