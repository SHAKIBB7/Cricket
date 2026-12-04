import { MatchScorecard } from '@/domain/cricket/types';
import {
  claimFieldsFor,
  clearedClaimFields,
  isListedScorer,
  isMatchOwner,
  listedScorerUids,
  scorerUidsWithAdded,
  scorerUidsWithRemoved,
} from '@/domain/cricket/matchSharing';
import { queueMutationSafely } from '../sync/queueMutationSafely';
import { MatchRepository } from './MatchRepository';

/**
 * Multi-scorer sharing operations (Phase 3.1a, 2026-12-04).
 *
 * Every operation follows the MatchRepository persistence
 * pattern: mutate the local Dexie record through
 * MatchRepository.saveMatch (which queues the regular
 * UPSERT_MATCH), then queue a targeted UPSERT_MATCH_SHARING op
 * carrying only the sharing fields, so the Firestore
 * document's top level — where firestore.rules and the
 * shared-match pull query read scorerUids / activeScorerUid —
 * lands even when the actor is a scorer (a scorer's full
 * UPSERT_MATCH deliberately omits the top-level sharing
 * fields; see SyncEngine.executeRemoteOperation).
 *
 * The authorisation checks here are the client-side mirror of
 * firestore.rules — the rules are the enforcement point; these
 * checks keep an honest client from queueing writes the rules
 * would deny (which would park as FAILED sync ops).
 *
 * Result contract for the UI: { ok: true, match } on success,
 * { ok: false, reason } otherwise — reason is a stable machine
 * string, not display copy.
 */
export type MatchSharingResult =
  | { ok: true; match: MatchScorecard }
  | {
      ok: false;
      reason:
        | 'match-not-found'
        | 'not-owner'
        | 'not-listed'
        | 'invalid-scorer'
        | 'already-listed'
        | 'list-full';
    };

async function persistSharingChange(match: MatchScorecard): Promise<void> {
  await MatchRepository.saveMatch(match);
  await queueMutationSafely(
    'UPSERT_MATCH_SHARING',
    {
      id: match.id,
      scorerUids: listedScorerUids(match),
      activeScorerUid: match.activeScorerUid ?? null,
      activeScorerClaimedAt: match.activeScorerClaimedAt ?? null,
      updatedAt: match.updatedAt,
    },
    match.id,
  );
}

export class MatchSharingService {
  /**
   * Owner-only: admit `scorerUid` as a co-scorer. The owner
   * identifies co-scorers by Firebase uid (the users collection
   * is owner-read-only under the rules, so there is no
   * email lookup path — surfacing uids is the UI wave's job).
   */
  static async addScorer(
    matchId: string,
    scorerUid: string,
    actorUid: string,
  ): Promise<MatchSharingResult> {
    const match = await MatchRepository.getMatch(matchId);
    if (!match) return { ok: false, reason: 'match-not-found' };
    if (!isMatchOwner(match, actorUid)) return { ok: false, reason: 'not-owner' };
    const next = scorerUidsWithAdded(match, scorerUid);
    if (!next) {
      if (typeof scorerUid !== 'string' || scorerUid.length === 0 || scorerUid === match.userId) {
        return { ok: false, reason: 'invalid-scorer' };
      }
      if (listedScorerUids(match).includes(scorerUid)) {
        return { ok: false, reason: 'already-listed' };
      }
      return { ok: false, reason: 'list-full' };
    }
    match.scorerUids = next;
    await persistSharingChange(match);
    return { ok: true, match };
  }

  /**
   * Owner-only: remove a co-scorer. If the removed scorer held
   * the scoring claim, the claim is cleared in the same write
   * (the owner is the only actor allowed to clear it).
   */
  static async removeScorer(
    matchId: string,
    scorerUid: string,
    actorUid: string,
  ): Promise<MatchSharingResult> {
    const match = await MatchRepository.getMatch(matchId);
    if (!match) return { ok: false, reason: 'match-not-found' };
    if (!isMatchOwner(match, actorUid)) return { ok: false, reason: 'not-owner' };
    match.scorerUids = scorerUidsWithRemoved(match, scorerUid);
    if (match.activeScorerUid === scorerUid) {
      Object.assign(match, clearedClaimFields());
    }
    await persistSharingChange(match);
    return { ok: true, match };
  }

  /**
   * Take (or retake) the single-active-scorer claim. Admitted
   * for the owner and for listed scorers — taking the claim
   * from another holder IS the hand-off. Anyone else is
   * rejected here and by the rules.
   */
  static async claimScoring(matchId: string, actorUid: string): Promise<MatchSharingResult> {
    const match = await MatchRepository.getMatch(matchId);
    if (!match) return { ok: false, reason: 'match-not-found' };
    if (!isMatchOwner(match, actorUid) && !isListedScorer(match, actorUid)) {
      return { ok: false, reason: 'not-listed' };
    }
    Object.assign(match, claimFieldsFor(actorUid, new Date().toISOString()));
    await persistSharingChange(match);
    return { ok: true, match };
  }

  /**
   * Owner-only: clear the claim back to null (frees the match;
   * any listed scorer may then claim it). A scorer who wants
   * to hand back asks the owner to clear, or the next scorer
   * simply takes the claim over via claimScoring.
   */
  static async releaseScoringClaim(
    matchId: string,
    actorUid: string,
  ): Promise<MatchSharingResult> {
    const match = await MatchRepository.getMatch(matchId);
    if (!match) return { ok: false, reason: 'match-not-found' };
    if (!isMatchOwner(match, actorUid)) return { ok: false, reason: 'not-owner' };
    Object.assign(match, clearedClaimFields());
    await persistSharingChange(match);
    return { ok: true, match };
  }
}
