/**
 * Multi-scorer sharing predicates and field transforms
 * (Phase 3.1a, 2026-12-04).
 *
 * The sharing model is SINGLE-ACTIVE-SCORER with hand-off:
 * concurrent dual-writer ball-by-ball is not viable on the
 * existing write model (DomainEvent.version is a per-instance
 * replay counter, not a CAS token, and cloud sync resolves by
 * updatedAt last-write-wins), so exactly one person scores at
 * a time and the claim is how that right moves:
 *
 *  - The match OWNER (MatchScorecard.userId) manages the
 *    co-scorer list and may always score.
 *  - A LISTED SCORER (uid in scorerUids) may read and update
 *    the match, but may SCORE only while holding the claim
 *    (activeScorerUid === their uid). Any listed scorer may
 *    take the claim over (set it to their own uid); only the
 *    owner may clear it back to null.
 *  - Firestore rules enforce the same contract in the cloud
 *    (see firestore.rules: since Wave R2 the state lives on
 *    matches/{id}/sharing/state — the matches update rule
 *    splits owner/scorer branches with membership and the
 *    claim read from that subdocument, and the live_matches
 *    rule lets a claim-holding scorer publish under the same
 *    checks).
 *
 * Everything here is pure and total: malformed or absent
 * sharing state degrades to the pre-sharing owner-only
 * behaviour, so legacy records need no migration.
 */
import type { MatchScorecard } from './types';

/** Hard cap on co-scorers per match — mirrored by the
 * scorerUids bound in firestore.rules isValidMatch. */
export const MAX_MATCH_SCORERS = 10;

/** The subset of a match record the sharing logic reads. */
export type MatchSharingView = Pick<
  MatchScorecard,
  'userId' | 'scorerUids' | 'activeScorerUid' | 'activeScorerClaimedAt'
>;

function isUsableUid(uid: string | null | undefined): uid is string {
  return typeof uid === 'string' && uid.length > 0;
}

/** The record's owner uid, or null when the record carries none
 * (locally created, never pulled — treated as unshared). */
export function matchOwnerUid(match: MatchSharingView): string | null {
  return isUsableUid(match.userId) ? match.userId : null;
}

export function isMatchOwner(
  match: MatchSharingView,
  uid: string | null | undefined,
): boolean {
  const owner = matchOwnerUid(match);
  return owner !== null && isUsableUid(uid) && uid === owner;
}

/** Normalised co-scorer list: non-string/empty entries and the
 * owner themself are dropped, duplicates removed. */
export function listedScorerUids(match: MatchSharingView): string[] {
  const owner = matchOwnerUid(match);
  const out: string[] = [];
  if (Array.isArray(match.scorerUids)) {
    for (const entry of match.scorerUids) {
      if (isUsableUid(entry) && entry !== owner && !out.includes(entry)) {
        out.push(entry);
      }
    }
  }
  return out;
}

export function isListedScorer(
  match: MatchSharingView,
  uid: string | null | undefined,
): boolean {
  return isUsableUid(uid) && listedScorerUids(match).includes(uid);
}

/** True when the user is a co-scorer on someone else's match —
 * the signal list surfaces use to badge a match as shared
 * (the record itself always carries the owner's uid in
 * userId, never the scorer's). */
export function isSharedWithUser(
  match: MatchSharingView,
  uid: string | null | undefined,
): boolean {
  return isListedScorer(match, uid) && !isMatchOwner(match, uid);
}

/** The uid currently holding the scoring claim, or null. A
 * claim held by a uid that is neither owner nor listed scorer
 * (stale — e.g. the scorer was removed) reads as no claim. */
export function scoringClaimHolder(match: MatchSharingView): string | null {
  const claim = match.activeScorerUid;
  if (!isUsableUid(claim)) return null;
  if (claim === matchOwnerUid(match)) return claim;
  return isListedScorer(match, claim) ? claim : null;
}

export function holdsScoringClaim(
  match: MatchSharingView,
  uid: string | null | undefined,
): boolean {
  const holder = scoringClaimHolder(match);
  return holder !== null && isUsableUid(uid) && uid === holder;
}

/**
 * Who may score right now: the owner always may (they own the
 * match and can clear or retake the claim at will); a listed
 * scorer may only while holding the claim; everyone else may
 * not. When the record has no owner uid (never synced), only
 * the local/anonymous behaviour remains — canScoreMatch is
 * false for every uid and callers fall back to today's
 * local-only flow.
 */
export function canScoreMatch(
  match: MatchSharingView,
  uid: string | null | undefined,
): boolean {
  if (!isUsableUid(uid)) return false;
  return isMatchOwner(match, uid) || holdsScoringClaim(match, uid);
}

/**
 * The scorerUids list with `uid` added, or null when the add
 * is not admissible: unusable uid, the owner themself, already
 * listed, or the list is at MAX_MATCH_SCORERS.
 */
export function scorerUidsWithAdded(
  match: MatchSharingView,
  uid: string,
): string[] | null {
  if (!isUsableUid(uid)) return null;
  if (uid === matchOwnerUid(match)) return null;
  const current = listedScorerUids(match);
  if (current.includes(uid)) return null;
  if (current.length >= MAX_MATCH_SCORERS) return null;
  return [...current, uid];
}

/** The scorerUids list with `uid` removed (no-op copy when the
 * uid was not listed). */
export function scorerUidsWithRemoved(
  match: MatchSharingView,
  uid: string,
): string[] {
  return listedScorerUids(match).filter((entry) => entry !== uid);
}

/** Claim fields for `uid` taking (or retaking) the claim at
 * the given ISO timestamp. */
export function claimFieldsFor(
  uid: string,
  claimedAtIso: string,
): { activeScorerUid: string; activeScorerClaimedAt: string } {
  return { activeScorerUid: uid, activeScorerClaimedAt: claimedAtIso };
}

/** Claim fields for the owner clearing the claim. */
export function clearedClaimFields(): {
  activeScorerUid: null;
  activeScorerClaimedAt: null;
} {
  return { activeScorerUid: null, activeScorerClaimedAt: null };
}
