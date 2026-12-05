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
import { db } from '../database/dexie-db';
import { queueMutationSafely } from '../sync/queueMutationSafely';
import { MatchRepository } from './MatchRepository';

/**
 * Multi-scorer sharing operations (Phase 3.1a, 2026-12-04).
 *
 * Every operation follows the MatchRepository persistence
 * pattern: mutate the local Dexie record through
 * MatchRepository.saveMatch (which queues the regular
 * UPSERT_MATCH), then queue a targeted UPSERT_MATCH_SHARING op
 * carrying only the sharing fields. Wave R2 (audit 2026-12-05
 * #6/#12): the op now lands on the matches/{id}/sharing/state
 * SUBDOCUMENT — where firestore.rules read scorerUids /
 * activeScorerUid — instead of the match document's top level,
 * so public match reads no longer expose the uid list. The
 * local Dexie record shape is unchanged (see
 * SyncEngine.executeRemoteOperation for the write side and
 * applySharingState for the pull side).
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
      // The match owner's uid: SyncEngine uses it to gate the
      // Wave R2 migration cleanup (only an owner execution may
      // deleteField the legacy top-level keys off the match
      // document) — never as an authorisation input; the rules
      // decide who may write.
      ownerUid: match.userId ?? null,
      scorerUids: listedScorerUids(match),
      activeScorerUid: match.activeScorerUid ?? null,
      activeScorerClaimedAt: match.activeScorerClaimedAt ?? null,
      updatedAt: match.updatedAt,
    },
    match.id,
  );
}

/**
 * Invite tokens (Wave R2, audit #12 backend): ≥128 bits of
 * platform randomness, hex-encoded (20 bytes = 160 bits =
 * 40 chars — comfortably inside the rules' 16..128 bound).
 * The token is a bearer capability for ONE thing — appending
 * your own uid to one match's scorer list — and the owner
 * revokes it by rotating (see the sharing rules header).
 */
export function generateInviteToken(): string {
  const bytes = new Uint8Array(20);
  const cryptoObj = globalThis.crypto;
  if (cryptoObj?.getRandomValues) {
    cryptoObj.getRandomValues(bytes);
  } else {
    // No CSPRNG available (exotic runtime): fall back to
    // Math.random — the token still has to exist for the flow
    // to work, and the rules bound the damage a guessed token
    // can do to a single list append.
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export type InviteTokenResult =
  | { ok: true; token: string }
  | { ok: false; reason: 'match-not-found' | 'not-owner' | 'unavailable' };

export type JoinMatchResult =
  | { ok: true; match: MatchScorecard }
  | { ok: false; reason: 'match-not-found' | 'invalid-link' | 'unavailable' };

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

  /**
   * Owner-only (Wave R2): the match's invite token, creating
   * and persisting one on the sharing/state subdocument when
   * none exists yet. Unlike the list/claim operations this is
   * a DIRECT cloud write, not an outbox op: the owner copies
   * the invite link the moment this returns, and a join
   * attempted before a queued op drained would meet a
   * tokenless subdocument and fail as "invalid link". The
   * token itself is cloud-only state — it never enters the
   * local record (the Dexie shape is unchanged), so re-asking
   * re-reads it from the subdocument. 'unavailable' covers
   * Firebase-not-configured and any write/read failure (the
   * caller can simply retry when back online).
   */
  static async ensureInviteToken(
    matchId: string,
    actorUid: string,
  ): Promise<InviteTokenResult> {
    const match = await MatchRepository.getMatch(matchId);
    if (!match) return { ok: false, reason: 'match-not-found' };
    if (!isMatchOwner(match, actorUid)) return { ok: false, reason: 'not-owner' };
    try {
      const cloud = await this.readSharingState(matchId);
      if (!cloud) return { ok: false, reason: 'unavailable' };
      if (typeof cloud.data?.inviteToken === 'string' && cloud.data.inviteToken) {
        return { ok: true, token: cloud.data.inviteToken };
      }
      const token = generateInviteToken();
      const written = await this.writeInviteToken(match, cloud.exists, token);
      if (!written) return { ok: false, reason: 'unavailable' };
      return { ok: true, token };
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
  }

  /**
   * Owner-only (Wave R2): retire the current invite link by
   * replacing the token. Existing scorers are unaffected —
   * rotation changes only the bearer capability, never the
   * list (the revocation semantics documented in the rules).
   */
  static async rotateInviteToken(
    matchId: string,
    actorUid: string,
  ): Promise<InviteTokenResult> {
    const match = await MatchRepository.getMatch(matchId);
    if (!match) return { ok: false, reason: 'match-not-found' };
    if (!isMatchOwner(match, actorUid)) return { ok: false, reason: 'not-owner' };
    try {
      const cloud = await this.readSharingState(matchId);
      if (!cloud) return { ok: false, reason: 'unavailable' };
      const token = generateInviteToken();
      const written = await this.writeInviteToken(match, cloud.exists, token);
      if (!written) return { ok: false, reason: 'unavailable' };
      return { ok: true, token };
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
  }

  /**
   * Reads the sharing/state subdocument for the invite flows.
   * Returns null when the state cannot be DETERMINED —
   * Firebase not configured, or the read itself failed — and
   * the caller reports 'unavailable' rather than guessing:
   * the distinction matters because writeInviteToken writes
   * create-shaped when it believes the state is absent, and
   * acting on a failed read could clobber a claim or a newer
   * list the read never saw. (For the owner callers here, a
   * genuinely absent state reads successfully as
   * exists:false — the rules admit the owner's read of a
   * not-yet-created state precisely so this flow can create
   * it.)
   */
  private static async readSharingState(
    matchId: string,
  ): Promise<{ exists: boolean; data: Record<string, unknown> | null } | null> {
    const { checkFirebaseConfigured, firestore } = await import(
      '../auth/firebase'
    );
    if (!checkFirebaseConfigured()) return null;
    const { doc, getDoc } = await import('firebase/firestore');
    try {
      const snap = await getDoc(
        doc(firestore, 'matches', matchId, 'sharing', 'state'),
      );
      return {
        exists: snap.exists(),
        data: snap.exists()
          ? (snap.data() as Record<string, unknown>)
          : null,
      };
    } catch {
      return null;
    }
  }

  /**
   * Persists an invite token on the subdocument: a targeted
   * updateDoc when the state exists (inviteToken only — the
   * claim, the list and any stale joinToken ride along
   * untouched, exactly as the rules' owner branch requires),
   * or the creating setDoc (seeded with the local record's
   * current list) when it does not.
   */
  private static async writeInviteToken(
    match: MatchScorecard,
    stateExists: boolean,
    token: string,
  ): Promise<boolean> {
    const { checkFirebaseConfigured, firestore } = await import(
      '../auth/firebase'
    );
    if (!checkFirebaseConfigured()) return false;
    const { doc, setDoc, updateDoc } = await import('firebase/firestore');
    const stateRef = doc(firestore, 'matches', match.id, 'sharing', 'state');
    if (stateExists) {
      await updateDoc(stateRef, { inviteToken: token });
    } else {
      await setDoc(stateRef, {
        scorerUids: listedScorerUids(match),
        inviteToken: token,
      });
    }
    return true;
  }

  /**
   * Join a shared match from an invite link (Wave R2, audit
   * #12 backend). The join itself is ONE blind write — the
   * joiner cannot (and must not) read the sharing state:
   * updateDoc appends their own uid via arrayUnion and
   * presents the link's token as joinToken; the rules admit
   * exactly that shape and nothing else (see the sharing
   * rules header). Any failure of that write — wrong/rotated
   * token, full list, no state document — is reported as
   * 'invalid-link': from the joiner's side they are
   * indistinguishable by design.
   *
   * After the write lands, the match + its state are pulled
   * into local Dexie (direct db.matches.put, like the sync
   * pull — deliberately NOT MatchRepository.saveMatch, whose
   * queued UPSERT_MATCH would try to push the owner's match
   * back as the joiner) so the match appears in the joiner's
   * archive as a shared match immediately; its event log is
   * stored alongside, and later pulls keep it converged.
   */
  static async joinMatchViaInvite(
    matchId: string,
    token: string,
    uid: string,
  ): Promise<JoinMatchResult> {
    if (!matchId || !token || !uid) {
      return { ok: false, reason: 'invalid-link' };
    }
    const { checkFirebaseConfigured, firestore } = await import(
      '../auth/firebase'
    );
    if (!checkFirebaseConfigured()) {
      return { ok: false, reason: 'unavailable' };
    }
    const { doc, getDoc, updateDoc, arrayUnion } = await import(
      'firebase/firestore'
    );
    const stateRef = doc(firestore, 'matches', matchId, 'sharing', 'state');
    try {
      await updateDoc(stateRef, {
        scorerUids: arrayUnion(uid),
        joinToken: token,
      });
    } catch {
      return { ok: false, reason: 'invalid-link' };
    }

    try {
      const matchSnap = await getDoc(doc(firestore, 'matches', matchId));
      if (!matchSnap.exists()) return { ok: false, reason: 'match-not-found' };
      const data = matchSnap.data() as Record<string, unknown>;
      const scorecard = (data.scorecard_data || data) as MatchScorecard;
      if (!scorecard?.id) return { ok: false, reason: 'match-not-found' };
      // The record keeps the OWNER's uid — never the joiner's —
      // so list surfaces badge it as shared and pushes preserve
      // ownership (the shared-pull invariant).
      scorecard.userId = data.userId as string;
      const { SyncEngine, applySharingState, applyCloudSharingFields } =
        await import('../sync/SyncEngine');
      const stateSnap = await getDoc(stateRef);
      if (stateSnap.exists()) {
        applySharingState(
          scorecard,
          stateSnap.data() as Record<string, unknown>,
        );
      } else {
        // Defensive: the join write landed, so a state exists;
        // if the read raced a delete, the legacy path is the
        // only fallback left.
        applyCloudSharingFields(scorecard, data);
      }
      scorecard.syncStatus = 'SYNCED';
      await db.matches.put(scorecard);
      // Wave Y2 dual-read: a Y2 match carries its log in
      // eventChunks, not in scorecard_data — resolve exactly
      // like the sync pulls do (chunks authoritative, embedded
      // events the pre-Y2 fallback).
      const events = await SyncEngine.resolveCloudMatchEvents(
        matchId,
        data,
        scorecard,
      );
      if (Array.isArray(events) && events.length > 0) {
        // Same normalisation SyncEngine.applyRemoteMatchEvents
        // applies on the pull path (eventId / matchId filled).
        const normalized = events.map((evt: any) => ({
          ...evt,
          eventId:
            evt.eventId ||
            evt.id ||
            `evt_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          matchId: evt.matchId || matchId,
        }));
        await db.match_events.bulkPut(normalized);
      }
      return { ok: true, match: scorecard };
    } catch {
      // The join itself landed in the cloud; only the local
      // pull-in failed. The next sync's shared pull discovers
      // the match through the collection-group query and
      // restores it — report 'unavailable' (retryable), not
      // 'invalid-link' (which would tell the user the link is
      // dead when it is not).
      return { ok: false, reason: 'unavailable' };
    }
  }
}
