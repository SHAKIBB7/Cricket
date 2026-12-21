/**
 * TournamentPublishService — Tournament Centre Phase 1
 * (2026-12-13). Publishes ONE public snapshot document per
 * tournament to Firestore `live_tournaments/{tournamentId}` so
 * spectators can follow fixtures, results, the points table and
 * stats without signing in.
 *
 * Discipline mirrors LivePublishService:
 *  - strip-undefined before every write (an undefined field once
 *    silently broke all live publishing — mandatory);
 *  - throttled per tournament (trailing edge, latest wins);
 *  - offline-safe: a failed write retries with backoff while the
 *    app stays open, and the tournament screen re-publishes on
 *    load whenever the Public Page switch is on (self-heal);
 *  - switch OFF deletes the public document.
 *
 * The snapshot builder is a pure function so its shape is pinned
 * by unit tests without Firestore.
 */

import { deleteDoc, doc, setDoc } from 'firebase/firestore';
import { checkFirebaseConfigured, firestore } from '../auth/firebase';
import { stripUndefinedForFirestore } from '../sync/SyncEngine';
import { TournamentEngine } from '@/domain/tournament/TournamentEngine';
import { NetRunRateEngine } from '@/domain/tournament/NetRunRateEngine';
import { MvpEngine } from '@/domain/tournament/MvpEngine';
import type { Tournament } from '@/domain/tournament/types';
import type { MatchScorecard } from '@/domain/cricket/types';
import type { SavedTeam } from '../database/dexie-db';
import { playerNameKey } from '@/domain/cricket/formatters';
import type {
  LiveTournamentDocument,
  LiveTournamentFixture,
  LiveTournamentPlayer,
  LiveTournamentSquad,
} from '@/domain/live/types';

export const LIVE_TOURNAMENTS_COLLECTION = 'live_tournaments';

const TOP_LEADERS = 10;
/** Phase 4 caps: bound the public snapshot size. */
const MAX_SQUAD_TEAMS = 32;
const MAX_SQUAD_PLAYERS = 30;
const MAX_NAME_CHARS = 80;
/** Rules bounds (firestore.rules isValidLiveTournament): the
 * builder must never emit a snapshot the rules reject, or every
 * publish is permission-denied forever with the switch showing
 * ON (audit 2026-12-14: 21 teams x 1 meeting = 210 fixtures). */
const MAX_TEAMS = 32;
const MAX_FIXTURES = 200;
const MAX_TOURNAMENT_NAME_CHARS = 120;
const MAX_FORMAT_CHARS = 40;
const PUBLISH_THROTTLE_MS = 2_000;
const RETRY_BASE_MS = 5_000;
const RETRY_MAX_MS = 60_000;

/**
 * Build the public snapshot for a tournament. Pure: same inputs,
 * same document (except updatedAtMs). Optional fixture fields are
 * carried only when present; the caller still strip-undefineds
 * the whole document before writing.
 */
const capName = (name: string): string => name.slice(0, MAX_NAME_CHARS);
const round2 = (n: number): number => Math.round(n * 100) / 100;

interface SquadAccumulator {
  name: string;
  playerId?: string;
  matchIds: Set<string>;
}

/**
 * Phase 4: per-team squads with per-player tournament stats.
 * Squad membership merges three sources, identity by canonical
 * playerNameKey within the team (display names never mutated):
 *  1. the saved team record matched by name (captain/manager +
 *     stable playerIds) — the pre-tournament squad;
 *  2. match squads + innings appearances in this tournament's
 *     matches — anyone who actually played;
 *  3. leader-table names for the team (belt and braces).
 * Stats come from the SAME engines as the leaders tables
 * (NetRunRateEngine leaderboards, MvpEngine) — full lists, not
 * top-10 — so a profile can never disagree with the Stats tab.
 * Returns undefined when no team has any player (field omitted).
 */
function buildSquads(
  tournament: Tournament,
  matches: MatchScorecard[],
  savedTeams: SavedTeam[],
  battingLeaders: ReturnType<typeof NetRunRateEngine.generateLeaderboard>['battingLeaders'],
  bowlingLeaders: ReturnType<typeof NetRunRateEngine.generateLeaderboard>['bowlingLeaders'],
  mvpLeaders: ReturnType<typeof MvpEngine.generateMvpTable>,
): LiveTournamentSquad[] | undefined {
  const savedByNameKey = new Map<string, SavedTeam>();
  for (const saved of savedTeams) {
    const key = playerNameKey(saved.name);
    if (key && !savedByNameKey.has(key)) savedByNameKey.set(key, saved);
  }

  const tournamentMatches = NetRunRateEngine.selectTournamentMatches(
    tournament.id,
    matches,
  );

  // Appearances + identity harvest from played matches.
  const appearances = new Map<string, SquadAccumulator>();
  // Identity is playerId-first, exactly like the leaderboards:
  // name-only keying merged two distinct same-named players in
  // one team into one squad entry carrying the wrong player's
  // stats (audit 2026-12-14). Name key is the legacy fallback.
  const accKey = (team: string, name: string, playerId?: string) =>
    playerId
      ? `${playerNameKey(team)}|pid:${playerId}`
      : `${playerNameKey(team)}|${playerNameKey(name)}`;
  const noteAppearance = (
    team: string,
    name: string,
    matchId: string,
    playerId?: string,
  ) => {
    const clean = name.trim();
    if (!clean || !team.trim()) return;
    const key = accKey(team, clean, playerId);
    let acc = appearances.get(key);
    if (!acc && playerId) {
      // Same person previously noted without an id: adopt the
      // name-keyed entry so appearances stay in one place.
      const nameKey = accKey(team, clean);
      acc = appearances.get(nameKey);
      if (acc && !acc.playerId) {
        appearances.delete(nameKey);
        appearances.set(key, acc);
      } else {
        acc = undefined;
      }
    }
    if (!acc) {
      acc = { name: clean, matchIds: new Set() };
      appearances.set(key, acc);
    }
    acc.matchIds.add(matchId);
    if (playerId && !acc.playerId) acc.playerId = playerId;
  };
  for (const match of tournamentMatches) {
    for (const p of match.teamASquad ?? []) {
      noteAppearance(match.teamA, p.name, match.id, p.id || undefined);
    }
    for (const p of match.teamBSquad ?? []) {
      noteAppearance(match.teamB, p.name, match.id, p.id || undefined);
    }
    for (const inn of [match.firstInnings, match.secondInnings]) {
      if (!inn) continue;
      for (const p of inn.players ?? []) {
        noteAppearance(inn.team, p.name, match.id, p.playerId || undefined);
      }
      for (const b of inn.bowlers ?? []) {
        noteAppearance(inn.bowlingTeam, b.name, match.id, b.playerId || undefined);
      }
    }
  }

  const battingByKey = new Map(
    battingLeaders.map((b) => [accKey(b.team, b.name, b.playerId), b]),
  );
  const bowlingByKey = new Map(
    bowlingLeaders.map((b) => [accKey(b.team, b.name, b.playerId), b]),
  );
  const mvpByKey = new Map(
    mvpLeaders.map((m) => [accKey(m.team, m.name, m.playerId ?? undefined), m]),
  );

  const squads: LiveTournamentSquad[] = [];
  for (const teamName of tournament.teams.slice(0, MAX_SQUAD_TEAMS)) {
    const saved = savedByNameKey.get(playerNameKey(teamName));
    const members = new Map<string, SquadAccumulator>();

    for (const p of saved?.players ?? []) {
      const clean = p.name.trim();
      if (!clean) continue;
      members.set(accKey(teamName, clean, p.id || undefined), {
        name: clean,
        playerId: p.id || undefined,
        matchIds: new Set(),
      });
    }
    // Anyone who appeared for this team, plus leader names.
    const teamPrefix = `${playerNameKey(teamName)}|`;
    for (const [key, acc] of appearances) {
      if (!key.startsWith(teamPrefix)) continue;
      const existing =
        members.get(key) ??
        (acc.playerId ? members.get(accKey(teamName, acc.name)) : undefined);
      if (existing) {
        existing.matchIds = acc.matchIds;
        if (!existing.playerId && acc.playerId) existing.playerId = acc.playerId;
      } else {
        members.set(key, acc);
      }
    }
    for (const leader of [...battingLeaders, ...bowlingLeaders, ...mvpLeaders]) {
      if (playerNameKey(leader.team) !== playerNameKey(teamName)) continue;
      const leaderId =
        ('playerId' in leader ? leader.playerId : undefined) || undefined;
      const key = accKey(teamName, leader.name, leaderId);
      if (!members.has(key) && !members.has(accKey(teamName, leader.name))) {
        members.set(key, {
          name: leader.name,
          playerId: leaderId,
          matchIds: new Set(),
        });
      }
    }

    if (members.size === 0) continue;

    const captainKey = saved?.captain ? playerNameKey(saved.captain) : '';
    const players: LiveTournamentPlayer[] = [...members.values()].map((acc) => {
      const key = accKey(teamName, acc.name, acc.playerId);
      const nameKey = accKey(teamName, acc.name);
      // Name-key fallback only reaches leaders that carry no
      // playerId themselves (id'd leaders sit under pid keys),
      // so same-named distinct players cannot cross-match here.
      const bat = battingByKey.get(key) ?? battingByKey.get(nameKey);
      const bowl = bowlingByKey.get(key) ?? bowlingByKey.get(nameKey);
      const mvp = mvpByKey.get(key) ?? mvpByKey.get(nameKey);
      const player: LiveTournamentPlayer = {
        name: capName(acc.name),
        matches: acc.matchIds.size,
      };
      const playerId = acc.playerId || mvp?.playerId || undefined;
      if (playerId) player.playerId = playerId;
      if (captainKey && playerNameKey(acc.name) === captainKey) {
        player.captain = true;
      }
      if (bat && bat.innings > 0) {
        player.batting = {
          innings: bat.innings,
          runs: bat.runs,
          highScore: bat.highScore,
          average: round2(bat.average),
          strikeRate: round2(bat.strikeRate),
          fifties: bat.fifties,
          hundreds: bat.hundreds,
          fours: bat.fours,
          sixes: bat.sixes,
        };
      }
      if (bowl && bowl.innings > 0) {
        player.bowling = {
          innings: bowl.innings,
          wickets: bowl.wickets,
          bestFigures: bowl.bestFigures,
          economy: round2(bowl.economy),
          average: round2(bowl.average),
        };
      }
      if (mvp && mvp.awards > 0) player.momAwards = mvp.awards;
      return player;
    });

    // Captain first, then most matches, most runs, name.
    players.sort(
      (a, b) =>
        Number(b.captain ?? false) - Number(a.captain ?? false) ||
        b.matches - a.matches ||
        (b.batting?.runs ?? 0) - (a.batting?.runs ?? 0) ||
        a.name.localeCompare(b.name),
    );

    const squad: LiveTournamentSquad = {
      team: capName(teamName),
      players: players.slice(0, MAX_SQUAD_PLAYERS),
    };
    if (saved?.captain?.trim()) squad.captain = capName(saved.captain.trim());
    if (saved?.manager?.trim()) squad.manager = capName(saved.manager.trim());
    squads.push(squad);
  }

  return squads.length > 0 ? squads : undefined;
}

export function buildTournamentSnapshot(
  tournament: Tournament,
  matches: MatchScorecard[],
  ownerUid: string,
  nowMs: number,
  savedTeams: SavedTeam[] = [],
): LiveTournamentDocument {
  const fixtures: LiveTournamentFixture[] = (tournament.fixtures ?? [])
    .slice(0, MAX_FIXTURES)
    .map((f) => {
    const completed =
      !!f.winner || f.isTie || f.resultType === 'TIE' || f.resultType === 'NO_RESULT';
    // Bug Hunt 8 T9: every nested string is length-capped so a
    // pathological record cannot push the snapshot past the
    // Firestore 1 MiB document limit.
    const out: LiveTournamentFixture = {
      id: String(f.id ?? '').slice(0, 120),
      round: typeof f.round === 'number' && Number.isFinite(f.round) ? f.round : 0,
      stage: String(f.stage ?? '').slice(0, 40),
      homeTeam: capName(String(f.homeTeam ?? '')),
      status: completed ? 'completed' : 'scheduled',
    };
    if (f.awayTeam) out.awayTeam = capName(f.awayTeam);
    if (f.scheduledAt) out.scheduledAt = String(f.scheduledAt).slice(0, 40);
    if (f.venue) out.venue = String(f.venue).slice(0, 120);
    if (f.winner) out.winner = capName(f.winner);
    if (f.resultText) out.resultText = String(f.resultText).slice(0, 200);
    else if (f.isTie || f.resultType === 'TIE') out.resultText = 'Match tied';
    else if (f.resultType === 'NO_RESULT') out.resultText = 'No result';
    else if (f.winner) out.resultText = `${capName(f.winner)} won`;
    if (f.matchId) out.matchId = String(f.matchId).slice(0, 120);
    return out;
  });

  const standings = TournamentEngine.standings(tournament, matches)
    .slice(0, MAX_TEAMS)
    .map((s) => ({
    team: capName(String(s.team ?? '')),
    played: s.played,
    wins: s.wins,
    losses: s.losses,
    ties: s.ties,
    points: s.points,
    netRunRate: s.netRunRate,
  }));

  const { battingLeaders, bowlingLeaders } = NetRunRateEngine.generateLeaderboard(
    tournament.id,
    matches,
  );
  const mvpLeaders = MvpEngine.generateMvpTable(tournament.id, matches);

  const snapshot: LiveTournamentDocument = {
    schemaVersion: 1,
    tournamentId: tournament.id,
    ownerUid,
    // Bug Hunt 8 T9: legacy records may lack format/name —
    // never crash, and never publish an empty name (rules
    // require length >= 1).
    name:
      String(tournament.name ?? '').trim().slice(0, MAX_TOURNAMENT_NAME_CHARS) ||
      'Tournament',
    format: String(tournament.format ?? 'league').slice(0, MAX_FORMAT_CHARS) || 'league',
    matchOvers: Math.min(100, Math.max(1, tournament.matchOvers || 1)),
    teams: (tournament.teams ?? []).slice(0, MAX_TEAMS).map((t) => capName(String(t ?? ''))),
    fixtures,
    standings,
    leaders: {
      batting: battingLeaders.slice(0, TOP_LEADERS).map((b) => ({
        name: capName(String(b.name ?? '')),
        team: capName(String(b.team ?? '')),
        value: b.runs,
        detail: `HS ${b.highScore} · SR ${b.strikeRate.toFixed(1)}`,
      })),
      bowling: bowlingLeaders.slice(0, TOP_LEADERS).map((b) => ({
        name: capName(String(b.name ?? '')),
        team: capName(String(b.team ?? '')),
        value: b.wickets,
        detail: `Best ${b.bestFigures} · Econ ${b.economy.toFixed(2)}`,
      })),
      mvp: mvpLeaders.slice(0, TOP_LEADERS).map((m) => ({
        name: capName(String(m.name ?? '')),
        team: capName(String(m.team ?? '')),
        value: m.awards,
        detail: `${m.awards} ${m.awards === 1 ? 'award' : 'awards'}`,
      })),
    },
    updatedAtMs: nowMs,
  };
  if (tournament.champion) snapshot.champion = capName(tournament.champion);
  const squads = buildSquads(
    tournament,
    matches,
    savedTeams,
    battingLeaders,
    bowlingLeaders,
    mvpLeaders,
  );
  if (squads) snapshot.squads = squads;
  return snapshot;
}

interface PendingPublish {
  tournament: Tournament;
  matches: MatchScorecard[];
  savedTeams: SavedTeam[];
  ownerUid: string;
  timer: ReturnType<typeof setTimeout> | null;
  retryDelayMs: number;
  /** Set when unpublish wins over a queued publish. */
  cancelled: boolean;
  /** Bumped by unpublish; a write that resolves after an
   * unpublish must delete again instead of resurrecting. */
  generation: number;
}

const pending = new Map<string, PendingPublish>();

/**
 * Production Readiness 2026-12-16 (C): persistent pending-delete
 * queue, mirroring LivePublishService. An unpublish whose
 * deleteDoc failed (offline, signed out, app closed) used to
 * leave the public tournament doc up forever with no retry —
 * the owner switched it OFF and it stayed public. The intent is
 * queued in localStorage BEFORE the delete attempt, removed on
 * success, cancelled by a re-publish, and drained on
 * publish/unpublish/online. It survives the local database wipe
 * (which unpublishes tournaments first — see LocalDatabaseWipe).
 */
const PENDING_DELETES_KEY = 'csp:liveTournamentPendingDeletes';
let onlineHookInstalled = false;

function readPendingTournamentDeletes(): string[] {
  try {
    const raw = window.localStorage.getItem(PENDING_DELETES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === 'string' && id !== '')
      : [];
  } catch {
    return [];
  }
}

function writePendingTournamentDeletes(list: string[]): void {
  try {
    if (list.length === 0) window.localStorage.removeItem(PENDING_DELETES_KEY);
    else window.localStorage.setItem(PENDING_DELETES_KEY, JSON.stringify(list));
  } catch {
    // Storage unavailable: delete falls back to best-effort.
  }
}

function queuePendingTournamentDelete(tournamentId: string): void {
  if (typeof window === 'undefined') return;
  const list = readPendingTournamentDeletes();
  if (!list.includes(tournamentId)) {
    writePendingTournamentDeletes([...list, tournamentId]);
  }
}

function cancelPendingTournamentDelete(tournamentId: string): void {
  if (typeof window === 'undefined') return;
  const list = readPendingTournamentDeletes();
  if (list.includes(tournamentId)) {
    writePendingTournamentDeletes(list.filter((id) => id !== tournamentId));
  }
}

export function drainPendingTournamentDeletes(): void {
  if (typeof window === 'undefined') return;
  // Offline Phase 2: install the reconnect hook BEFORE any
  // early return, so a startup drain while offline still
  // retries the moment connectivity returns.
  if (!onlineHookInstalled) {
    onlineHookInstalled = true;
    window.addEventListener('online', () => drainPendingTournamentDeletes());
  }
  if (!checkFirebaseConfigured()) return;
  for (const tournamentId of readPendingTournamentDeletes()) {
    // A newer ON intent owns the document; never delete it.
    const intent = publishIntent.get(tournamentId);
    if (intent?.on) {
      cancelPendingTournamentDelete(tournamentId);
      continue;
    }
    void (async () => {
      try {
        await deleteDoc(doc(firestore, LIVE_TOURNAMENTS_COLLECTION, tournamentId));
        cancelPendingTournamentDelete(tournamentId);
      } catch {
        // Still failing: stays queued for the next drain trigger.
      }
    })();
  }
}

/** Bug Hunt 8 T3: per-tournament publish intent, surviving the
 * pending-entry lifecycle. OFF→ON during an in-flight write:
 * the stale write's success handler must not delete the newer
 * ON snapshot. Only when the LATEST intent is OFF may a stale
 * write delete again. */
const publishIntent = new Map<string, { generation: number; on: boolean }>();
let intentSeq = 0;
function noteIntent(id: string, on: boolean): number {
  const generation = ++intentSeq;
  publishIntent.set(id, { generation, on });
  return generation;
}

async function writeSnapshot(entry: PendingPublish): Promise<void> {
  const snapshot = buildTournamentSnapshot(
    entry.tournament,
    entry.matches,
    entry.ownerUid,
    Date.now(),
    entry.savedTeams,
  );
  const clean = stripUndefinedForFirestore(snapshot);
  await setDoc(doc(firestore, LIVE_TOURNAMENTS_COLLECTION, entry.tournament.id), clean);
}

function schedule(entry: PendingPublish, delayMs: number): void {
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    entry.timer = null;
    if (entry.cancelled) return;
    const generationAtWrite = entry.generation;
    writeSnapshot(entry)
      .then(async () => {
        entry.retryDelayMs = RETRY_BASE_MS;
        if (pending.get(entry.tournament.id) === entry) {
          pending.delete(entry.tournament.id);
        }
        // Unpublish raced this in-flight write and its delete
        // landed first: delete again so the public page the
        // owner just switched off does not resurrect. But if a
        // NEWER publish (OFF→ON) owns the document now, this
        // stale handler must not delete its snapshot (T3).
        const intent = publishIntent.get(entry.tournament.id);
        const newerPublishOwns =
          intent !== undefined &&
          intent.on &&
          intent.generation !== generationAtWrite;
        if (
          !newerPublishOwns &&
          (entry.cancelled || entry.generation !== generationAtWrite)
        ) {
          await deleteDoc(
            doc(firestore, LIVE_TOURNAMENTS_COLLECTION, entry.tournament.id),
          ).catch(() => {
            // C: resurrection guard must not be best-effort.
            queuePendingTournamentDelete(entry.tournament.id);
          });
        }
      })
      .catch((err: unknown) => {
        if (entry.cancelled) return;
        // permission-denied is not transient (rules bound, wrong
        // owner, clock skew): retrying forever only burns quota
        // silently. Stop; the screen-load self-heal re-tries
        // after the owner fixes the cause.
        const code = (err as { code?: string } | null)?.code;
        if (code === 'permission-denied') {
          if (pending.get(entry.tournament.id) === entry) {
            pending.delete(entry.tournament.id);
          }
          return;
        }
        // Offline hiccup: retry with capped backoff while the
        // app stays open. The tournament screen also
        // re-publishes on load, so a closed app self-heals.
        entry.retryDelayMs = Math.min(entry.retryDelayMs * 2, RETRY_MAX_MS);
        schedule(entry, entry.retryDelayMs);
      });
  }, delayMs);
}

/**
 * Queue a publish for this tournament (throttled, latest wins).
 * No-op when Firebase is unconfigured or there is no signed-in
 * owner — the public page needs an owner uid for the rules.
 */
export function publishTournament(
  tournament: Tournament,
  matches: MatchScorecard[],
  ownerUid: string | null | undefined,
  savedTeams: SavedTeam[] = [],
): void {
  if (!ownerUid || !checkFirebaseConfigured()) return;
  cancelPendingTournamentDelete(tournament.id);
  drainPendingTournamentDeletes();
  const existing = pending.get(tournament.id);
  if (existing) {
    existing.tournament = tournament;
    existing.matches = matches;
    existing.savedTeams = savedTeams;
    existing.ownerUid = ownerUid;
    existing.cancelled = false;
    existing.generation = noteIntent(tournament.id, true);
    if (!existing.timer) schedule(existing, PUBLISH_THROTTLE_MS);
    return;
  }
  const entry: PendingPublish = {
    tournament,
    matches,
    savedTeams,
    ownerUid,
    timer: null,
    retryDelayMs: RETRY_BASE_MS,
    cancelled: false,
    generation: noteIntent(tournament.id, true),
  };
  pending.set(tournament.id, entry);
  schedule(entry, 0);
}

/** Remove the public snapshot (switch OFF). Cancels any queued
 * publish first so a trailing write cannot resurrect it. */
export async function unpublishTournament(tournamentId: string): Promise<void> {
  noteIntent(tournamentId, false);
  const existing = pending.get(tournamentId);
  if (existing) {
    existing.cancelled = true;
    existing.generation += 1;
    if (existing.timer) clearTimeout(existing.timer);
    pending.delete(tournamentId);
  }
  queuePendingTournamentDelete(tournamentId);
  if (!checkFirebaseConfigured()) return;
  try {
    await deleteDoc(doc(firestore, LIVE_TOURNAMENTS_COLLECTION, tournamentId));
    cancelPendingTournamentDelete(tournamentId);
  } catch (err) {
    // Queued above: the next publish/unpublish/online drains it.
    throw err;
  }
  drainPendingTournamentDeletes();
}

/** Test hook: drop all queued publishes/timers. */
export function __resetTournamentPublishForTests(): void {
  publishIntent.clear();
  for (const entry of pending.values()) {
    entry.cancelled = true;
    if (entry.timer) clearTimeout(entry.timer);
  }
  pending.clear();
}
