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
import type {
  LiveTournamentDocument,
  LiveTournamentFixture,
} from '@/domain/live/types';

export const LIVE_TOURNAMENTS_COLLECTION = 'live_tournaments';

const TOP_LEADERS = 10;
const PUBLISH_THROTTLE_MS = 2_000;
const RETRY_BASE_MS = 5_000;
const RETRY_MAX_MS = 60_000;

/**
 * Build the public snapshot for a tournament. Pure: same inputs,
 * same document (except updatedAtMs). Optional fixture fields are
 * carried only when present; the caller still strip-undefineds
 * the whole document before writing.
 */
export function buildTournamentSnapshot(
  tournament: Tournament,
  matches: MatchScorecard[],
  ownerUid: string,
  nowMs: number,
): LiveTournamentDocument {
  const fixtures: LiveTournamentFixture[] = tournament.fixtures.map((f) => {
    const completed = !!f.winner || f.isTie || f.resultType === 'NO_RESULT';
    const out: LiveTournamentFixture = {
      id: f.id,
      round: f.round,
      stage: f.stage,
      homeTeam: f.homeTeam,
      status: completed ? 'completed' : 'scheduled',
    };
    if (f.awayTeam) out.awayTeam = f.awayTeam;
    if (f.scheduledAt) out.scheduledAt = f.scheduledAt;
    if (f.venue) out.venue = f.venue;
    if (f.winner) out.winner = f.winner;
    if (f.resultText) out.resultText = f.resultText;
    else if (f.isTie) out.resultText = 'Match tied';
    else if (f.resultType === 'NO_RESULT') out.resultText = 'No result';
    else if (f.winner) out.resultText = `${f.winner} won`;
    if (f.matchId) out.matchId = f.matchId;
    return out;
  });

  const standings = TournamentEngine.standings(tournament, matches).map((s) => ({
    team: s.team,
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
    name: tournament.name,
    format: tournament.format,
    matchOvers: tournament.matchOvers,
    teams: [...tournament.teams],
    fixtures,
    standings,
    leaders: {
      batting: battingLeaders.slice(0, TOP_LEADERS).map((b) => ({
        name: b.name,
        team: b.team,
        value: b.runs,
        detail: `HS ${b.highScore} · SR ${b.strikeRate.toFixed(1)}`,
      })),
      bowling: bowlingLeaders.slice(0, TOP_LEADERS).map((b) => ({
        name: b.name,
        team: b.team,
        value: b.wickets,
        detail: `Best ${b.bestFigures} · Econ ${b.economy.toFixed(2)}`,
      })),
      mvp: mvpLeaders.slice(0, TOP_LEADERS).map((m) => ({
        name: m.name,
        team: m.team,
        value: m.awards,
        detail: `${m.awards} ${m.awards === 1 ? 'award' : 'awards'}`,
      })),
    },
    updatedAtMs: nowMs,
  };
  if (tournament.champion) snapshot.champion = tournament.champion;
  return snapshot;
}

interface PendingPublish {
  tournament: Tournament;
  matches: MatchScorecard[];
  ownerUid: string;
  timer: ReturnType<typeof setTimeout> | null;
  retryDelayMs: number;
  /** Set when unpublish wins over a queued publish. */
  cancelled: boolean;
}

const pending = new Map<string, PendingPublish>();

async function writeSnapshot(entry: PendingPublish): Promise<void> {
  const snapshot = buildTournamentSnapshot(
    entry.tournament,
    entry.matches,
    entry.ownerUid,
    Date.now(),
  );
  const clean = stripUndefinedForFirestore(snapshot);
  await setDoc(doc(firestore, LIVE_TOURNAMENTS_COLLECTION, entry.tournament.id), clean);
}

function schedule(entry: PendingPublish, delayMs: number): void {
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    entry.timer = null;
    if (entry.cancelled) return;
    writeSnapshot(entry)
      .then(() => {
        entry.retryDelayMs = RETRY_BASE_MS;
        if (pending.get(entry.tournament.id) === entry) {
          pending.delete(entry.tournament.id);
        }
      })
      .catch(() => {
        if (entry.cancelled) return;
        // Offline / permission hiccup: retry with capped backoff
        // while the app stays open. The tournament screen also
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
): void {
  if (!ownerUid || !checkFirebaseConfigured()) return;
  const existing = pending.get(tournament.id);
  if (existing) {
    existing.tournament = tournament;
    existing.matches = matches;
    existing.ownerUid = ownerUid;
    existing.cancelled = false;
    if (!existing.timer) schedule(existing, PUBLISH_THROTTLE_MS);
    return;
  }
  const entry: PendingPublish = {
    tournament,
    matches,
    ownerUid,
    timer: null,
    retryDelayMs: RETRY_BASE_MS,
    cancelled: false,
  };
  pending.set(tournament.id, entry);
  schedule(entry, 0);
}

/** Remove the public snapshot (switch OFF). Cancels any queued
 * publish first so a trailing write cannot resurrect it. */
export async function unpublishTournament(tournamentId: string): Promise<void> {
  const existing = pending.get(tournamentId);
  if (existing) {
    existing.cancelled = true;
    if (existing.timer) clearTimeout(existing.timer);
    pending.delete(tournamentId);
  }
  if (!checkFirebaseConfigured()) return;
  await deleteDoc(doc(firestore, LIVE_TOURNAMENTS_COLLECTION, tournamentId));
}

/** Test hook: drop all queued publishes/timers. */
export function __resetTournamentPublishForTests(): void {
  for (const entry of pending.values()) {
    entry.cancelled = true;
    if (entry.timer) clearTimeout(entry.timer);
  }
  pending.clear();
}
