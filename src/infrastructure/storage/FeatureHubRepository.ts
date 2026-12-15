import { db, SavedTeam, UserProfileRecord } from '../database/dexie-db';
import { filterToLocalOwner, resolveLocalOwnerUid } from '../auth/localOwnerScope';
import { Tournament } from '@/domain/tournament/types';
import { normalizeTournamentFormat } from '@/domain/tournament/shared';
import { canonicalStringify, fnv1aChecksum } from '../sync/eventChunks';
import { queueMutationSafely } from '../sync/queueMutationSafely';

export class FeatureHubRepository {
  // ── Teams ──
  static async loadTeams(): Promise<SavedTeam[]> {
    const teams = await db.teams.orderBy('createdAt').reverse().toArray();
    return filterToLocalOwner(teams);
  }

  static async countTeams(): Promise<number> {
    // Bug Hunt 8 S6: Home counts are account-scoped.
    return (await filterToLocalOwner(await db.teams.toArray())).length;
  }

  /**
   * Wave P (audit #22): teams half of the career-stats archive
   * fingerprint. The teams table is squad-sized (a handful of
   * records), so reading it in full is cheap.
   *
   * Bug Hunt 6 BH6-24: like the matches half, the fingerprint is
   * content-sensitive — a per-record FNV-1a hash over each
   * team's canonical JSON — because a squad member can be
   * replaced while the team's updatedAt stamp is preserved
   * (restore / sync merge), and count + max stamp alone served
   * the stale squad's careers all session.
   */
  static async getTeamsFingerprint(): Promise<{
    count: number;
    maxUpdatedAt: string;
    contentHash: string;
  }> {
    const teams = await db.teams.toArray();
    let maxUpdatedAt = '';
    let contentHash = '';
    for (const t of teams) {
      const stamp = t.updatedAt || t.createdAt || '';
      if (stamp > maxUpdatedAt) maxUpdatedAt = stamp;
      contentHash = fnv1aChecksum(
        `${contentHash}|${t.id}:${fnv1aChecksum(canonicalStringify(t))}`
      );
    }
    return { count: teams.length, maxUpdatedAt, contentHash };
  }

  static async saveTeam(team: SavedTeam): Promise<void> {
    team.syncStatus = 'PENDING';
    team.updatedAt = new Date().toISOString();
    await db.teams.put(team);
    // P3-M4 + D3-1: record a failed queue write durably instead
    // of leaving the team PENDING forever with no op behind it —
    // including when the SyncEngine chunk itself fails to load
    // (queueMutationSafely never throws; see its header).
    await queueMutationSafely('UPSERT_TEAM', team, team.id);
  }

  static async saveTeams(teams: SavedTeam[]): Promise<void> {
    const now = new Date().toISOString();
    for (const team of teams) {
      team.syncStatus = 'PENDING';
      team.updatedAt = now;
    }
    await db.teams.bulkPut(teams);
    for (const team of teams) {
      // P3-M4 + D3-1: see saveTeam. The helper never throws, so
      // one team's chunk failure cannot abort the loop and leave
      // the remaining teams unqueued after the bulkPut committed.
      await queueMutationSafely('UPSERT_TEAM', team, team.id);
    }
  }

  static async deleteTeam(id: string): Promise<void> {
    await db.teams.delete(id);
    // P3-M4 + D3-1: the record is gone; app_metadata is the surface.
    await queueMutationSafely('DELETE_TEAM', { id }, id);
  }

  // ── Tournaments ──
  static async loadTournaments(): Promise<Tournament[]> {
    const tournaments = await filterToLocalOwner(
      await db.tournaments.orderBy('createdAt').reverse().toArray(),
    );
    // Bug Hunt 6 BH6-11: load-time format defaulting — a stored
    // legacy record with no format gains the resolved one (from
    // its fixtures, else knockout) for every consumer of this
    // load, and the next save/sync of the record persists it.
    return tournaments.map((t) => normalizeTournamentFormat(t));
  }

  static async countTournaments(): Promise<number> {
    return (await filterToLocalOwner(await db.tournaments.toArray())).length;
  }

  static async getTournament(id: string): Promise<Tournament | undefined> {
    const tournament = await db.tournaments.get(id);
    return tournament ? normalizeTournamentFormat(tournament) : undefined;
  }

  static async saveTournament(tournament: Tournament): Promise<void> {
    // Bug Hunt 8 S3: every save is a new version — stamp it so
    // LWW / stale-op guards can tell edits apart (a frozen
    // updatedAt let a revived stale op overwrite a result).
    tournament.updatedAt = new Date().toISOString();
    tournament.syncStatus = 'PENDING';
    await db.tournaments.put(tournament);
    // P3-M4 + D3-1: record a failed queue write durably (see saveTeam).
    await queueMutationSafely('UPSERT_TOURNAMENT', tournament, tournament.id);
    // Bug Hunt 8 T2: a public tournament republishes after
    // EVERY save path (match completion, super-over linkage,
    // summary auto-link) — not only from the tournament screen.
    if (tournament.publicPage) {
      void (async () => {
        try {
          const ownerUid = tournament.userId || (await resolveLocalOwnerUid());
          if (!ownerUid) return;
          const [{ publishTournament }, { MatchRepository }] = await Promise.all([
            import('../live/TournamentPublishService'),
            import('./MatchRepository'),
          ]);
          const [matches, savedTeams] = await Promise.all([
            MatchRepository.getAllMatches(),
            FeatureHubRepository.loadTeams(),
          ]);
          publishTournament(tournament, matches, ownerUid, savedTeams);
        } catch {
          /* publish is best-effort; screen load self-heals */
        }
      })();
    }
  }

  static async deleteTournament(id: string): Promise<void> {
    await db.tournaments.delete(id);
    // P3-M4 + D3-1: the record is gone; app_metadata is the surface.
    await queueMutationSafely('DELETE_TOURNAMENT', { id }, id);
  }

  // ── User Profile ──
  static async loadProfile(expectedUid?: string): Promise<UserProfileRecord | undefined> {
    const profile = await db.user_profile.get('current');
    if (!profile) return undefined;
    if (expectedUid && profile.uid && profile.uid !== expectedUid) {
      // Enforce account isolation: do not return profile belonging to a different user
      return undefined;
    }
    return profile;
  }

  static async loadProfileByUid(uid: string): Promise<UserProfileRecord | undefined> {
    if (!uid) return undefined;
    const direct = await db.user_profile.get(uid);
    if (direct) return direct;
    const current = await db.user_profile.get('current');
    return current?.uid === uid ? current : undefined;
  }

  static async saveProfile(profile: Omit<UserProfileRecord, 'id'>): Promise<void> {
    const currentRecord: UserProfileRecord = { ...profile, id: 'current' };
    await db.user_profile.put(currentRecord);
    if (profile.uid) {
      await db.user_profile.put({ ...profile, id: profile.uid });
    }
  }

  static async clearProfile(): Promise<void> {
    await db.user_profile.delete('current');
  }
}
