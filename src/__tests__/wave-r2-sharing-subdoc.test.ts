/**
 * Wave R2 (audit 2026-12-05 #6 + #12 backend) sync tests:
 * sharing state moved from the match document's top level to
 * matches/{id}/sharing/state.
 *
 *  - UPSERT_MATCH no longer writes scorerUids / activeScorerUid
 *    / activeScorerClaimedAt onto the match document (the rules
 *    no longer admit them there), while the scorecard_data blob
 *    keeps embedding the local record's fields (local shape
 *    unchanged).
 *  - UPSERT_MATCH_SHARING writes the subdocument (claim keys
 *    absent when unclaimed, claimed-at as an epoch-ms number,
 *    joinToken cleared) and, on OWNER executions only, strips
 *    the legacy top-level keys off the match document.
 *  - The owner pull merges the subdocument OVER the blob, and
 *    migrates a pre-migration document on sight (subdoc created
 *    from the top level, top-level keys deleteField()d).
 *  - The shared pull discovers matches through ONE
 *    collection-group query over `sharing` (the F10 shape is
 *    unchanged: one array-contains where, single-field).
 *  - Sharing fields converge from the subdocument even when
 *    the match document's content LWW keeps the local copy.
 *
 * Firestore is an in-memory, path-aware mock in the F12 /
 * audit-fix suites' shape; rules enforcement of the same
 * contract lives in rules-tests/firestore-rules.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { db } from '../infrastructure/database/dexie-db';
import { SyncEngine } from '../infrastructure/sync/SyncEngine';
import { MatchSharingService } from '../infrastructure/storage/MatchSharingService';
import type { MatchScorecard } from '../domain/cricket/types';

const OWNER = 'uid-owner';
const SCORER = 'uid-scorer';
const MATCH_ID = 'match_r2_test';
const STATE_PATH = `matches/${MATCH_ID}/sharing/state`;
const MATCH_PATH = `matches/${MATCH_ID}`;

const { store, authHolder, DELETE_FIELD } = vi.hoisted(() => {
  // A class instance, NOT a plain object: the real deleteField()
  // returns a FieldValue (non-plain prototype), which
  // stripUndefinedForFirestore passes through by reference. A
  // plain-object sentinel would be deep-cloned by that walk and
  // lose its identity before the mock's applyWrite could see it.
  class DeleteFieldSentinel {
    readonly marker = 'r2-delete-field';
  }
  return {
    store: new Map<string, Record<string, any>>(),
    authHolder: { currentUser: null as any },
    DELETE_FIELD: new DeleteFieldSentinel(),
  };
});

function docRef(path: string): any {
  const segments = path.split('/');
  const id = segments[segments.length - 1];
  const parentPath = segments.slice(0, -1).join('/');
  return {
    type: 'doc',
    path,
    id,
    parent: parentPath
      ? {
          type: 'collection',
          path: parentPath,
          id: segments[segments.length - 2],
          parent: segments.length >= 3 ? docRef(segments.slice(0, -2).join('/')) : null,
        }
      : null,
  };
}

function applyWrite(existing: Record<string, any> | undefined, data: Record<string, any>, merge: boolean) {
  const out: Record<string, any> = merge && existing ? { ...existing } : {};
  for (const [key, value] of Object.entries(data)) {
    if (value === DELETE_FIELD) {
      delete out[key];
    } else if (value && typeof value === 'object' && '__r2ArrayUnion' in value) {
      const arr = Array.isArray(out[key]) ? [...out[key]] : [];
      if (!arr.includes(value.__r2ArrayUnion)) arr.push(value.__r2ArrayUnion);
      out[key] = arr;
    } else {
      out[key] = value;
    }
  }
  return out;
}

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    getFirestore: vi.fn().mockReturnValue({ isMockFirestore: true }),
    doc: vi.fn((_db: any, ...segments: string[]) => docRef(segments.join('/'))),
    collection: vi.fn((_db: any, name: string) => ({ type: 'collection', path: name, name })),
    collectionGroup: vi.fn((_db: any, name: string) => ({ type: 'collectionGroup', name })),
    where: vi.fn((field: string, op: string, val: any) => ({ field, op, val })),
    query: vi.fn((ref: any, ...filters: any[]) => ({ type: 'query', ref, filters })),
    deleteField: vi.fn(() => DELETE_FIELD),
    arrayUnion: vi.fn((value: any) => ({ __r2ArrayUnion: value })),
    setDoc: vi.fn(async (ref: any, data: any, options?: any) => {
      store.set(ref.path, applyWrite(store.get(ref.path), data, !!options?.merge));
    }),
    updateDoc: vi.fn(async (ref: any, data: any) => {
      const existing = store.get(ref.path);
      if (!existing) {
        const err: any = new Error('not-found');
        err.code = 'not-found';
        throw err;
      }
      store.set(ref.path, applyWrite(existing, data, true));
    }),
    deleteDoc: vi.fn(async (ref: any) => {
      store.delete(ref.path);
    }),
    getDoc: vi.fn(async (ref: any) => {
      const data = store.get(ref.path);
      return {
        exists: () => !!data,
        data: () => data,
        id: ref.id,
        ref,
      };
    }),
    getDocs: vi.fn(async (queryOrCol: any) => {
      const ref = queryOrCol?.type === 'query' ? queryOrCol.ref : queryOrCol;
      const filters = queryOrCol?.type === 'query' ? queryOrCol.filters : [];
      let paths: string[] = [];
      if (ref?.type === 'collection') {
        paths = [...store.keys()].filter(
          (p) => p.startsWith(`${ref.path}/`) && p.split('/').length === ref.path.split('/').length + 1,
        );
      } else if (ref?.type === 'collectionGroup') {
        paths = [...store.keys()].filter((p) => {
          const segments = p.split('/');
          return segments[segments.length - 2] === ref.name;
        });
      }
      const matched = paths.filter((p) => {
        const data = store.get(p)!;
        return filters.every((f: any) => {
          if (f.op === '==') return data[f.field] === f.val;
          if (f.op === 'array-contains') {
            return Array.isArray(data[f.field]) && data[f.field].includes(f.val);
          }
          return true;
        });
      });
      return {
        docs: matched.map((p) => ({
          id: p.split('/').pop(),
          data: () => store.get(p),
          ref: docRef(p),
        })),
        size: matched.length,
        empty: matched.length === 0,
      };
    }),
  };
});

vi.mock('../infrastructure/auth/firebase', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    firestore: { isMockFirestore: true },
    checkFirebaseConfigured: vi.fn().mockReturnValue(true),
    isFirebaseConfigured: true,
    auth: {
      get currentUser() {
        return authHolder.currentUser;
      },
    },
  };
});

vi.mock('../infrastructure/auth/supabase', () => ({
  getSupabaseClient: vi.fn().mockReturnValue({
    from: vi.fn().mockReturnValue({
      upsert: vi.fn().mockResolvedValue({ error: null }),
      delete: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      range: vi.fn().mockResolvedValue({ data: [], error: null }),
    }),
  }),
  checkSupabaseConfigured: vi.fn().mockReturnValue(false),
  supabase: null,
}));

function makeScorecard(overrides: Record<string, unknown> = {}): MatchScorecard {
  return {
    id: MATCH_ID,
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
    syncStatus: 'SYNCED',
    ...overrides,
  } as unknown as MatchScorecard;
}

function cloudMatchDoc(overrides: Record<string, any> = {}): Record<string, any> {
  return {
    id: MATCH_ID,
    userId: OWNER,
    teamA: 'Lions',
    teamB: 'Tigers',
    totalOvers: 20,
    status: 'ONGOING',
    currentInnings: 1,
    isPublic: false,
    createdAt: '2026-12-04T00:00:00.000Z',
    updatedAt: '2026-12-05T00:00:00.000Z',
    scorecard_data: makeScorecard({ updatedAt: '2026-12-05T00:00:00.000Z' }),
    ...overrides,
  };
}

function signIn(uid: string) {
  authHolder.currentUser = { uid, getIdToken: async () => 'tok' };
}

beforeEach(async () => {
  SyncEngine.stop();
  store.clear();
  authHolder.currentUser = null;
  await db.matches.clear();
  await db.match_events.clear();
  await db.sync_queue.clear();
  await db.app_metadata.clear();
  // Same harness stubs the audit-fix sync suite uses: node has
  // no navigator, the reachability probe would fetch for real,
  // and the session must follow signIn() below.
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
  vi.spyOn(SyncEngine, 'checkServerReachability').mockResolvedValue(true);
  vi.spyOn(SyncEngine, 'getAuthenticatedSession').mockImplementation(
    async () =>
      authHolder.currentUser
        ? {
            provider: 'firebase' as const,
            uid: authHolder.currentUser.uid,
            token: 'tok',
          }
        : null,
  );
});

afterEach(() => {
  SyncEngine.stop();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('Wave R2 — UPSERT_MATCH writes no top-level sharing fields', () => {
  it('owner push: match doc gains no sharing keys; the blob no longer embeds them either (BH6-35)', async () => {
    signIn(OWNER);
    const record = makeScorecard({
      scorerUids: [SCORER],
      activeScorerUid: SCORER,
      activeScorerClaimedAt: '2026-12-04T01:00:00.000Z',
    });
    await db.matches.put(record);
    await SyncEngine.queueMutation('UPSERT_MATCH', record, MATCH_ID);
    await SyncEngine.syncNow();

    const doc = store.get(MATCH_PATH);
    expect(doc).toBeTruthy();
    expect('scorerUids' in doc!).toBe(false);
    expect('activeScorerUid' in doc!).toBe(false);
    expect('activeScorerClaimedAt' in doc!).toBe(false);
    // Bug Hunt 6 BH6-35 (pin REVERSED from Wave R2): this used
    // to assert the scorecard_data blob embeds the local
    // record's sharing fields verbatim ("the local shape, not
    // cloud truth"). That embedding was itself the leak BH6-35
    // fixes — a PUBLIC match's blob exposed its scorer list and
    // active claim to any reader, defeating the R2 subdocument
    // move. The blob now carries NEITHER key; the LOCAL record
    // keeps its fields untouched (asserted in
    // bughunt6-wave3-backup-sync.test.ts).
    expect('scorerUids' in doc!.scorecard_data).toBe(false);
    expect('activeScorerUid' in doc!.scorecard_data).toBe(false);
  });
});

describe('Wave R2 — UPSERT_MATCH_SHARING writes the subdocument', () => {
  it('owner addScorer: subdoc created with the list; legacy top-level keys stripped off the match doc', async () => {
    signIn(OWNER);
    // A pre-migration cloud match doc still carrying the keys.
    store.set(
      MATCH_PATH,
      cloudMatchDoc({
        scorerUids: [],
        activeScorerUid: null,
        activeScorerClaimedAt: null,
      }),
    );
    await db.matches.put(makeScorecard());

    const res = await MatchSharingService.addScorer(MATCH_ID, SCORER, OWNER);
    expect(res.ok).toBe(true);
    await SyncEngine.syncNow();

    expect(store.get(STATE_PATH)).toEqual({ scorerUids: [SCORER] });
    const doc = store.get(MATCH_PATH)!;
    expect('scorerUids' in doc).toBe(false);
    expect('activeScorerUid' in doc).toBe(false);
    expect('activeScorerClaimedAt' in doc).toBe(false);
  });

  it('scorer claim: subdoc gains the claim with an epoch-ms stamp; a stale joinToken is cleared', async () => {
    signIn(SCORER);
    store.set(MATCH_PATH, cloudMatchDoc());
    store.set(STATE_PATH, {
      scorerUids: [SCORER],
      inviteToken: 'a'.repeat(40),
      joinToken: 'a'.repeat(40),
    });
    await db.matches.put(
      makeScorecard({ scorerUids: [SCORER], syncStatus: 'SYNCED' }),
    );

    const res = await MatchSharingService.claimScoring(MATCH_ID, SCORER);
    expect(res.ok).toBe(true);
    await SyncEngine.syncNow();

    const state = store.get(STATE_PATH)!;
    expect(state.scorerUids).toEqual([SCORER]);
    expect(state.activeScorerUid).toBe(SCORER);
    expect(typeof state.activeScorerClaimedAt).toBe('number');
    expect(state.activeScorerClaimedAt).toBeGreaterThan(0);
    // The sharing write cleared the stale join proof and left
    // the owner's inviteToken untouched.
    expect('joinToken' in state).toBe(false);
    expect(state.inviteToken).toBe('a'.repeat(40));
  });

  it('owner release: claim keys are REMOVED from the subdoc, not nulled', async () => {
    signIn(OWNER);
    store.set(MATCH_PATH, cloudMatchDoc());
    store.set(STATE_PATH, {
      scorerUids: [SCORER],
      activeScorerUid: SCORER,
      activeScorerClaimedAt: 1764900000000,
    });
    await db.matches.put(
      makeScorecard({
        scorerUids: [SCORER],
        activeScorerUid: SCORER,
        activeScorerClaimedAt: '2026-12-04T01:00:00.000Z',
      }),
    );

    const res = await MatchSharingService.releaseScoringClaim(MATCH_ID, OWNER);
    expect(res.ok).toBe(true);
    await SyncEngine.syncNow();

    const state = store.get(STATE_PATH)!;
    expect(state.scorerUids).toEqual([SCORER]);
    expect('activeScorerUid' in state).toBe(false);
    expect('activeScorerClaimedAt' in state).toBe(false);
  });
});

describe('Wave R2 — pulls read the subdocument', () => {
  it('owner pull: subdoc values override the blob’s stale sharing fields', async () => {
    signIn(OWNER);
    store.set(
      MATCH_PATH,
      cloudMatchDoc({
        scorecard_data: makeScorecard({
          updatedAt: '2026-12-05T00:00:00.000Z',
          scorerUids: ['uid-stale'],
          activeScorerUid: null,
          activeScorerClaimedAt: null,
        }),
      }),
    );
    const claimedMs = 1765000000000;
    store.set(STATE_PATH, {
      scorerUids: [SCORER],
      activeScorerUid: SCORER,
      activeScorerClaimedAt: claimedMs,
    });
    await db.matches.put(makeScorecard({ updatedAt: '2026-12-04T00:00:00.000Z' }));

    await SyncEngine.syncNow();

    const local = await db.matches.get(MATCH_ID);
    expect(local?.scorerUids).toEqual([SCORER]);
    expect(local?.activeScorerUid).toBe(SCORER);
    expect(local?.activeScorerClaimedAt).toBe(new Date(claimedMs).toISOString());
  });

  it('owner pull migrates a pre-migration document on sight', async () => {
    signIn(OWNER);
    const claimedIso = '2026-12-04T01:00:00.000Z';
    store.set(
      MATCH_PATH,
      cloudMatchDoc({
        scorerUids: [SCORER],
        activeScorerUid: SCORER,
        activeScorerClaimedAt: claimedIso,
      }),
    );
    // No subdoc, no local record: the pull restores AND migrates.
    await SyncEngine.syncNow();

    const state = store.get(STATE_PATH)!;
    expect(state.scorerUids).toEqual([SCORER]);
    expect(state.activeScorerUid).toBe(SCORER);
    expect(state.activeScorerClaimedAt).toBe(Date.parse(claimedIso));
    const doc = store.get(MATCH_PATH)!;
    expect('scorerUids' in doc).toBe(false);
    expect('activeScorerUid' in doc).toBe(false);
    expect('activeScorerClaimedAt' in doc).toBe(false);
    const local = await db.matches.get(MATCH_ID);
    expect(local?.scorerUids).toEqual([SCORER]);
    expect(local?.activeScorerUid).toBe(SCORER);
    expect(local?.activeScorerClaimedAt).toBe(claimedIso);
  });

  it('shared pull: a scorer discovers the match through the sharing collection group', async () => {
    signIn(SCORER);
    store.set(MATCH_PATH, cloudMatchDoc());
    store.set(STATE_PATH, { scorerUids: [SCORER] });

    await SyncEngine.syncNow();

    const local = await db.matches.get(MATCH_ID);
    expect(local).toBeTruthy();
    // Ownership is preserved — the record is the owner's.
    expect(local?.userId).toBe(OWNER);
    expect(local?.scorerUids).toEqual([SCORER]);
  });

  it('convergence: sharing fields follow the subdoc even when content LWW keeps the local copy', async () => {
    signIn(OWNER);
    store.set(
      MATCH_PATH,
      cloudMatchDoc({
        updatedAt: '2026-12-05T09:00:00.000Z',
        scorecard_data: makeScorecard({
          teamA: 'Cloud XI',
          updatedAt: '2026-12-05T09:00:00.000Z',
        }),
      }),
    );
    const claimedMs = 1765000000000;
    store.set(STATE_PATH, {
      scorerUids: [SCORER],
      activeScorerUid: SCORER,
      activeScorerClaimedAt: claimedMs,
    });
    await db.matches.put(
      makeScorecard({
        teamA: 'Local XI',
        updatedAt: '2026-12-05T10:00:00.000Z',
        scorerUids: [SCORER],
        activeScorerUid: null,
        activeScorerClaimedAt: null,
      }),
    );

    await SyncEngine.syncNow();

    const local = await db.matches.get(MATCH_ID);
    // Content: the newer local copy stands.
    expect(local?.teamA).toBe('Local XI');
    // Sharing: converged to the subdocument regardless.
    expect(local?.activeScorerUid).toBe(SCORER);
    expect(local?.activeScorerClaimedAt).toBe(new Date(claimedMs).toISOString());
  });
});

describe('Wave R2 — invite tokens + join (MatchSharingService)', () => {
  const TOKEN_PATTERN = /^[0-9a-f]{40}$/;

  it('ensureInviteToken: owner creates a ≥128-bit token on the subdoc; re-asking returns the same one', async () => {
    await db.matches.put(makeScorecard({ scorerUids: [SCORER] }));

    const first = await MatchSharingService.ensureInviteToken(MATCH_ID, OWNER);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.token).toMatch(TOKEN_PATTERN);
    expect(store.get(STATE_PATH)).toEqual({
      scorerUids: [SCORER],
      inviteToken: first.token,
    });

    const second = await MatchSharingService.ensureInviteToken(MATCH_ID, OWNER);
    expect(second).toEqual({ ok: true, token: first.token });
  });

  it('ensureInviteToken: non-owner and unknown match are rejected before any cloud write', async () => {
    await db.matches.put(makeScorecard());
    expect(await MatchSharingService.ensureInviteToken(MATCH_ID, SCORER)).toEqual({
      ok: false,
      reason: 'not-owner',
    });
    expect(await MatchSharingService.ensureInviteToken('nope', OWNER)).toEqual({
      ok: false,
      reason: 'match-not-found',
    });
    expect(store.get(STATE_PATH)).toBeUndefined();
  });

  it('rotateInviteToken: replaces the token, keeps the list', async () => {
    await db.matches.put(makeScorecard({ scorerUids: [SCORER] }));
    const first = await MatchSharingService.ensureInviteToken(MATCH_ID, OWNER);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const rotated = await MatchSharingService.rotateInviteToken(MATCH_ID, OWNER);
    expect(rotated.ok).toBe(true);
    if (!rotated.ok) return;
    expect(rotated.token).toMatch(TOKEN_PATTERN);
    expect(rotated.token).not.toBe(first.token);
    expect(store.get(STATE_PATH)).toEqual({
      scorerUids: [SCORER],
      inviteToken: rotated.token,
    });
  });

  it('joinMatchViaInvite: the blind write lands, then the match is pulled into the joiner’s Dexie as a shared match', async () => {
    const token = 'b'.repeat(40);
    store.set(
      MATCH_PATH,
      cloudMatchDoc({
        scorecard_data: {
          ...makeScorecard({ updatedAt: '2026-12-05T00:00:00.000Z' }),
          events: [
            { eventId: 'evt_r2_1', matchId: MATCH_ID, type: 'BALL_SCORED', version: 1 },
          ],
        },
      }),
    );
    store.set(STATE_PATH, { scorerUids: [], inviteToken: token });

    const res = await MatchSharingService.joinMatchViaInvite(MATCH_ID, token, SCORER);
    expect(res.ok).toBe(true);

    // The cloud side: exactly the join shape — own uid appended,
    // the presented token recorded as joinToken.
    const state = store.get(STATE_PATH)!;
    expect(state.scorerUids).toEqual([SCORER]);
    expect(state.joinToken).toBe(token);

    // The local side: the match is in the joiner's archive,
    // owned by the OWNER, badged shared via scorerUids, with
    // its event log stored.
    const local = await db.matches.get(MATCH_ID);
    expect(local?.userId).toBe(OWNER);
    expect(local?.scorerUids).toEqual([SCORER]);
    const events = await db.match_events.where('matchId').equals(MATCH_ID).toArray();
    expect(events.map((e) => e.eventId)).toEqual(['evt_r2_1']);
  });

  it('joinMatchViaInvite: a failed blind write (no state document) reports invalid-link and stores nothing', async () => {
    store.set(MATCH_PATH, cloudMatchDoc());
    // No sharing/state: updateDoc throws not-found in the mock,
    // as Firestore does — the rules-level rejections (wrong
    // token, full list, claim tampering) are pinned by the
    // emulator suite.
    const res = await MatchSharingService.joinMatchViaInvite(
      MATCH_ID,
      'c'.repeat(40),
      SCORER,
    );
    expect(res).toEqual({ ok: false, reason: 'invalid-link' });
    expect(await db.matches.get(MATCH_ID)).toBeUndefined();
  });

  it('joinMatchViaInvite: empty inputs are invalid-link without touching the cloud', async () => {
    expect(
      await MatchSharingService.joinMatchViaInvite(MATCH_ID, '', SCORER),
    ).toEqual({ ok: false, reason: 'invalid-link' });
    expect(
      await MatchSharingService.joinMatchViaInvite(MATCH_ID, 'c'.repeat(40), ''),
    ).toEqual({ ok: false, reason: 'invalid-link' });
    expect(store.get(STATE_PATH)).toBeUndefined();
  });
});
