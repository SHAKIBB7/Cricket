/**
 * Phase 3.1a (multi-scorer) unit tests:
 *  - the pure sharing predicates / transforms
 *    (domain/cricket/matchSharing.ts),
 *  - DomainEvent.actorId stamping in the engine (absent —
 *    byte-identical — when no actor is set),
 *  - sharing-state carriage engine <-> scorecard (an open
 *    score page must not strip scorerUids / the claim when it
 *    persists engine.toScorecard()),
 *  - MatchSharingService authorisation + persistence + the
 *    UPSERT_MATCH_SHARING outbox op.
 *
 * Firestore enforcement of the same contract lives in
 * rules-tests/firestore-rules.test.ts (emulator suite).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../infrastructure/database/dexie-db';
import { EventSourcedMatchEngine } from '../domain/cricket/match-engine/EventSourcedMatchEngine';
import type { MatchScorecard } from '../domain/cricket/types';
import {
  MAX_MATCH_SCORERS,
  canScoreMatch,
  claimFieldsFor,
  clearedClaimFields,
  holdsScoringClaim,
  isListedScorer,
  isMatchOwner,
  isSharedWithUser,
  listedScorerUids,
  scorerUidsWithAdded,
  scorerUidsWithRemoved,
  scoringClaimHolder,
} from '../domain/cricket/matchSharing';
import { MatchSharingService } from '../infrastructure/storage/MatchSharingService';

const OWNER = 'uid-owner';
const SCORER = 'uid-scorer';
const SCORER2 = 'uid-scorer-2';
const STRANGER = 'uid-stranger';

function makeEngine(extra: Record<string, unknown> = {}): EventSourcedMatchEngine {
  return new EventSourcedMatchEngine({
    id: 'match_sharing_test',
    teamA: 'Lions',
    teamB: 'Tigers',
    tossWinner: 'Lions',
    tossDecision: 'Batting',
    totalOvers: 20,
    strikerName: 'Tamim Iqbal',
    nonStrikerName: 'Litton Das',
    bowlerName: 'Mashrafe Mortaza',
    ...extra,
  } as never);
}

function makeScorecard(overrides: Record<string, unknown> = {}): MatchScorecard {
  return {
    id: 'match_sharing_test',
    teamA: 'Lions',
    teamB: 'Tigers',
    tossWinner: 'Lions',
    tossDecision: 'Batting',
    totalOvers: 20,
    status: 'ONGOING',
    currentInnings: 1,
    targetScore: 0,
    advancedSettings: { players: 11 },
    createdAt: '2026-12-04T00:00:00.000Z',
    updatedAt: '2026-12-04T00:00:00.000Z',
    userId: OWNER,
    ...overrides,
  } as unknown as MatchScorecard;
}

describe('matchSharing predicates', () => {
  const shared = { userId: OWNER, scorerUids: [SCORER, SCORER2], activeScorerUid: SCORER };

  it('owner / listed / shared classification', () => {
    expect(isMatchOwner(shared, OWNER)).toBe(true);
    expect(isMatchOwner(shared, SCORER)).toBe(false);
    expect(isListedScorer(shared, SCORER)).toBe(true);
    expect(isListedScorer(shared, STRANGER)).toBe(false);
    expect(isSharedWithUser(shared, SCORER)).toBe(true);
    expect(isSharedWithUser(shared, OWNER)).toBe(false);
    // The owner appearing in their own list is not a scorer.
    expect(isListedScorer({ userId: OWNER, scorerUids: [OWNER] }, OWNER)).toBe(false);
    expect(listedScorerUids({ userId: OWNER, scorerUids: [OWNER, SCORER, SCORER] })).toEqual([SCORER]);
  });

  it('pre-sharing records degrade to owner-only', () => {
    const legacy = { userId: OWNER };
    expect(isListedScorer(legacy, SCORER)).toBe(false);
    expect(scoringClaimHolder(legacy)).toBe(null);
    expect(canScoreMatch(legacy, OWNER)).toBe(true);
    expect(canScoreMatch(legacy, SCORER)).toBe(false);
    expect(canScoreMatch({}, OWNER)).toBe(false);
    expect(canScoreMatch(shared, null)).toBe(false);
    expect(canScoreMatch(shared, undefined)).toBe(false);
  });

  it('claim: only the holder (or the owner) may score', () => {
    expect(scoringClaimHolder(shared)).toBe(SCORER);
    expect(holdsScoringClaim(shared, SCORER)).toBe(true);
    expect(canScoreMatch(shared, SCORER)).toBe(true);
    expect(canScoreMatch(shared, SCORER2)).toBe(false);
    expect(canScoreMatch(shared, OWNER)).toBe(true);
    // No claim held: listed scorers must claim first.
    const unclaimed = { userId: OWNER, scorerUids: [SCORER], activeScorerUid: null };
    expect(canScoreMatch(unclaimed, SCORER)).toBe(false);
    expect(canScoreMatch(unclaimed, OWNER)).toBe(true);
    // A claim held by a since-removed scorer reads as no claim.
    const stale = { userId: OWNER, scorerUids: [SCORER2], activeScorerUid: SCORER };
    expect(scoringClaimHolder(stale)).toBe(null);
    expect(canScoreMatch(stale, SCORER)).toBe(false);
  });

  it('add: validation, duplicates, cap', () => {
    expect(scorerUidsWithAdded({ userId: OWNER }, SCORER)).toEqual([SCORER]);
    expect(scorerUidsWithAdded(shared, STRANGER)).toEqual([SCORER, SCORER2, STRANGER]);
    expect(scorerUidsWithAdded(shared, SCORER)).toBe(null);
    expect(scorerUidsWithAdded(shared, OWNER)).toBe(null);
    expect(scorerUidsWithAdded(shared, '')).toBe(null);
    const full = {
      userId: OWNER,
      scorerUids: Array.from({ length: MAX_MATCH_SCORERS }, (_, i) => `uid-${i}`),
    };
    expect(scorerUidsWithAdded(full, STRANGER)).toBe(null);
  });

  it('remove + claim field transforms', () => {
    expect(scorerUidsWithRemoved(shared, SCORER)).toEqual([SCORER2]);
    expect(scorerUidsWithRemoved(shared, STRANGER)).toEqual([SCORER, SCORER2]);
    expect(claimFieldsFor(SCORER, '2026-12-04T01:00:00.000Z')).toEqual({
      activeScorerUid: SCORER,
      activeScorerClaimedAt: '2026-12-04T01:00:00.000Z',
    });
    expect(clearedClaimFields()).toEqual({ activeScorerUid: null, activeScorerClaimedAt: null });
  });
});

describe('engine actorId stamping (Phase 3.1a)', () => {
  it('no actor set: events carry no actorId key at all (byte-identical)', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 1 });
    expect(engine.events.length).toBeGreaterThan(0);
    for (const ev of engine.events) {
      expect('actorId' in ev).toBe(false);
    }
    expect(JSON.stringify(engine.events)).not.toContain('actorId');
  });

  it('constructor actorId stamps MATCH_CREATED and BALL_SCORED', () => {
    const engine = makeEngine({ actorId: SCORER });
    engine.scoreBall({ runsScored: 4 });
    const created = engine.events.find((e) => e.type === 'MATCH_CREATED');
    const ball = engine.events.find((e) => e.type === 'BALL_SCORED');
    expect(created?.actorId).toBe(SCORER);
    expect(ball?.actorId).toBe(SCORER);
    expect(engine.currentActorId).toBe(SCORER);
  });

  it('setActorId affects only subsequent events; clearing restores unstamped', () => {
    const engine = makeEngine();
    engine.scoreBall({ runsScored: 0 });
    engine.setActorId(OWNER);
    engine.scoreBall({ runsScored: 2 });
    engine.setActorId(null);
    engine.scoreBall({ runsScored: 3 });
    const balls = engine.events.filter((e) => e.type === 'BALL_SCORED');
    expect(balls).toHaveLength(3);
    expect('actorId' in balls[0]).toBe(false);
    expect(balls[1].actorId).toBe(OWNER);
    expect('actorId' in balls[2]).toBe(false);
  });

  it('clone() preserves the actor for subsequent balls', () => {
    const engine = makeEngine({ actorId: SCORER });
    const cloned = engine.clone();
    cloned.scoreBall({ runsScored: 1 });
    const ball = cloned.events[cloned.events.length - 1];
    expect(ball.actorId).toBe(SCORER);
  });
});

describe('engine sharing carriage (fromScorecard -> toScorecard)', () => {
  it('round-trips userId, scorerUids and the claim', () => {
    const sc = makeScorecard({
      scorerUids: [SCORER],
      activeScorerUid: SCORER,
      activeScorerClaimedAt: '2026-12-04T01:00:00.000Z',
    });
    const engine = EventSourcedMatchEngine.fromScorecard(sc);
    engine.scoreBall({ runsScored: 1 });
    const out = engine.toScorecard();
    expect(out.userId).toBe(OWNER);
    expect(out.scorerUids).toEqual([SCORER]);
    expect(out.activeScorerUid).toBe(SCORER);
    expect(out.activeScorerClaimedAt).toBe('2026-12-04T01:00:00.000Z');
  });

  it('an unshared record gains no sharing keys through the engine', () => {
    const sc = makeScorecard({ userId: undefined });
    delete (sc as unknown as Record<string, unknown>).userId;
    const engine = EventSourcedMatchEngine.fromScorecard(sc);
    const out = engine.toScorecard() as unknown as Record<string, unknown>;
    expect('userId' in out).toBe(false);
    expect('scorerUids' in out).toBe(false);
    expect('activeScorerUid' in out).toBe(false);
    expect('activeScorerClaimedAt' in out).toBe(false);
  });
});

describe('MatchSharingService', () => {
  beforeEach(async () => {
    await db.matches.clear();
    await db.sync_queue.clear();
    await db.app_metadata.clear();
    await db.matches.put(makeScorecard());
  });

  async function sharingOps() {
    const ops = await db.sync_queue.orderBy('createdAt').toArray();
    return ops.filter((op) => op.operationType === 'UPSERT_MATCH_SHARING');
  }

  it('owner adds a scorer: record updated + UPSERT_MATCH and SHARING ops queued', async () => {
    const res = await MatchSharingService.addScorer('match_sharing_test', SCORER, OWNER);
    expect(res.ok).toBe(true);
    const stored = await db.matches.get('match_sharing_test');
    expect(stored?.scorerUids).toEqual([SCORER]);

    const ops = await db.sync_queue.orderBy('createdAt').toArray();
    expect(ops.some((op) => op.operationType === 'UPSERT_MATCH')).toBe(true);
    const sharing = await sharingOps();
    expect(sharing).toHaveLength(1);
    expect(sharing[0].payload.scorerUids).toEqual([SCORER]);
    expect(sharing[0].payload.activeScorerUid).toBe(null);
    // Wave R2: the op also carries the owner's uid so the sync
    // execution can gate its migration cleanup (owner-only
    // deleteField of the legacy top-level keys).
    expect(sharing[0].payload.ownerUid).toBe(OWNER);
    // P3-H1 provenance: the op is stamped with the ACTOR's uid.
    expect(sharing[0].entityId).toBe('match_sharing_test');
  });

  it('add: non-owner, duplicate, owner-as-scorer and unknown match are rejected', async () => {
    expect(await MatchSharingService.addScorer('nope', SCORER, OWNER)).toEqual({
      ok: false,
      reason: 'match-not-found',
    });
    expect(await MatchSharingService.addScorer('match_sharing_test', SCORER, STRANGER)).toEqual({
      ok: false,
      reason: 'not-owner',
    });
    expect(await MatchSharingService.addScorer('match_sharing_test', OWNER, OWNER)).toEqual({
      ok: false,
      reason: 'invalid-scorer',
    });
    await MatchSharingService.addScorer('match_sharing_test', SCORER, OWNER);
    expect(await MatchSharingService.addScorer('match_sharing_test', SCORER, OWNER)).toEqual({
      ok: false,
      reason: 'already-listed',
    });
  });

  it('add: the list caps at MAX_MATCH_SCORERS', async () => {
    for (let i = 0; i < MAX_MATCH_SCORERS; i++) {
      const res = await MatchSharingService.addScorer('match_sharing_test', `uid-x${i}`, OWNER);
      expect(res.ok).toBe(true);
    }
    expect(await MatchSharingService.addScorer('match_sharing_test', STRANGER, OWNER)).toEqual({
      ok: false,
      reason: 'list-full',
    });
  });

  it('claim: listed scorer takes it, stranger cannot, owner releases, scorer cannot release', async () => {
    await MatchSharingService.addScorer('match_sharing_test', SCORER, OWNER);

    expect(await MatchSharingService.claimScoring('match_sharing_test', STRANGER)).toEqual({
      ok: false,
      reason: 'not-listed',
    });

    const claim = await MatchSharingService.claimScoring('match_sharing_test', SCORER);
    expect(claim.ok).toBe(true);
    const stored = await db.matches.get('match_sharing_test');
    expect(stored?.activeScorerUid).toBe(SCORER);
    expect(typeof stored?.activeScorerClaimedAt).toBe('string');
    expect(canScoreMatch(stored!, SCORER)).toBe(true);

    expect(await MatchSharingService.releaseScoringClaim('match_sharing_test', SCORER)).toEqual({
      ok: false,
      reason: 'not-owner',
    });
    const release = await MatchSharingService.releaseScoringClaim('match_sharing_test', OWNER);
    expect(release.ok).toBe(true);
    const after = await db.matches.get('match_sharing_test');
    expect(after?.activeScorerUid).toBe(null);
    expect(after?.activeScorerClaimedAt).toBe(null);
  });

  it('hand-off: a second listed scorer takes the claim over', async () => {
    await MatchSharingService.addScorer('match_sharing_test', SCORER, OWNER);
    await MatchSharingService.addScorer('match_sharing_test', SCORER2, OWNER);
    await MatchSharingService.claimScoring('match_sharing_test', SCORER);
    const take = await MatchSharingService.claimScoring('match_sharing_test', SCORER2);
    expect(take.ok).toBe(true);
    const stored = await db.matches.get('match_sharing_test');
    expect(stored?.activeScorerUid).toBe(SCORER2);
    expect(canScoreMatch(stored!, SCORER)).toBe(false);
    expect(canScoreMatch(stored!, SCORER2)).toBe(true);
  });

  it('remove: owner-only, and removing the claim holder clears the claim', async () => {
    await MatchSharingService.addScorer('match_sharing_test', SCORER, OWNER);
    await MatchSharingService.claimScoring('match_sharing_test', SCORER);

    expect(await MatchSharingService.removeScorer('match_sharing_test', SCORER, SCORER)).toEqual({
      ok: false,
      reason: 'not-owner',
    });
    const res = await MatchSharingService.removeScorer('match_sharing_test', SCORER, OWNER);
    expect(res.ok).toBe(true);
    const stored = await db.matches.get('match_sharing_test');
    expect(stored?.scorerUids).toEqual([]);
    expect(stored?.activeScorerUid).toBe(null);
  });
});
