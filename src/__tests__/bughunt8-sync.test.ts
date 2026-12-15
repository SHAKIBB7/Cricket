/**
 * Bug Hunt 8 (2026-12-15) — sync regression pins S1–S7.
 * Adapted from the read-only audit probes (which asserted the
 * buggy outcomes); assertions here pin the fixed behaviour.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
const { store, authState, gate } = vi.hoisted(() => ({
  store: {} as Record<string, Record<string, any>>,
  authState: { uid: 'uid_a' as string | null },
  gate: { armed: false, entered: null as null | (() => void), promise: null as null | Promise<void> },
}));

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual: any = await importOriginal();
  const key = (c: string, id: string, rest: any[]) => rest.length ? `${c}/${id}/${rest.join('/')}` : c;
  return {
    ...actual,
    getFirestore: vi.fn().mockReturnValue({}),
    collection: vi.fn((_db: any, name: string, ...rest: any[]) => ({ type: 'collection', name: rest.length ? `${name}/${rest.join('/')}` : name })),
    doc: vi.fn((_db: any, collection: string, id: string, ...rest: any[]) => ({ type: 'doc', collection: key(collection, id, rest.slice(0, -1)), id: rest.length ? rest[rest.length - 1] : id, ref: null })),
    where: vi.fn((field: string, op: string, val: any) => ({ field, op, val })),
    query: vi.fn((colRef: any, ...filters: any[]) => ({ type: 'query', colRef, filters })),
    setDoc: vi.fn(async (docRef: any, data: any, options: any) => {
      if (gate.armed && docRef.collection === 'matches') { gate.armed = false; gate.entered?.(); await gate.promise; }
      const col = docRef.collection;
      if (!store[col]) store[col] = {};
      store[col][docRef.id] = options?.merge && store[col][docRef.id] ? { ...store[col][docRef.id], ...data } : { ...data };
    }),
    updateDoc: vi.fn(async (docRef: any, data: any) => {
      const col = docRef.collection; if (!store[col]) store[col] = {};
      store[col][docRef.id] = { ...(store[col][docRef.id] || {}), ...data };
    }),
    getDoc: vi.fn(async (docRef: any) => {
      const data = store[docRef.collection]?.[docRef.id];
      return { exists: () => !!data, data: () => data, id: docRef.id };
    }),
    getDocs: vi.fn(async (q: any) => {
      let colName = ''; const constraints: any[] = [];
      if (q.type === 'query') { colName = q.colRef.name; for (const f of q.filters) if (f.field && f.val !== undefined) constraints.push(f); }
      else if (q.type === 'collection') colName = q.name;
      const all = Object.values(store[colName] || {});
      const matched = all.filter((d: any) => constraints.every((f) => f.op === '==' ? d[f.field] === f.val : f.op === 'array-contains' ? Array.isArray(d[f.field]) && d[f.field].includes(f.val) : true));
      return { docs: matched.map((d: any) => ({ id: d.id, data: () => d, ref: { collection: colName, id: d.id } })), size: matched.length, empty: matched.length === 0 };
    }),
    deleteDoc: vi.fn(async (docRef: any) => { if (store[docRef.collection]) delete store[docRef.collection][docRef.id]; }),
    deleteField: vi.fn(() => '__delete__'),
  };
});

vi.mock('../infrastructure/auth/firebase', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    auth: { get currentUser() { return authState.uid ? { uid: authState.uid } : null; } },
    firestore: {},
    getFirebaseDb: vi.fn().mockReturnValue({}),
    checkFirebaseConfigured: vi.fn().mockReturnValue(true),
    isFirebaseConfigured: true,
    getFirebaseConfigDiagnostics: vi.fn().mockReturnValue({ isConfigured: true, missingVariables: [] }),
  };
});

import { db } from '../infrastructure/database/dexie-db';
import { SyncEngine } from '../infrastructure/sync/SyncEngine';
import { FeatureHubRepository } from '../infrastructure/storage/FeatureHubRepository';
import { GroundRepository } from '../infrastructure/storage/GroundRepository';
import { MatchRepository } from '../infrastructure/storage/MatchRepository';
import { FirebaseAuthService } from '../infrastructure/auth/FirebaseAuthService';
import { setLocalOwnerUid, resetLocalOwnerScope } from '../infrastructure/auth/localOwnerScope';
import { loadCareerPlayers, clearCareerPlayersCache } from '../features/players/careerStats';

const A = 'uid_a', B = 'uid_b';
const old = new Date(Date.now() - 2 * 3600e3).toISOString();
function op(partial: any) { return { status: 'PENDING', retryCount: 0, createdAt: '2026-12-01T00:00:00.000Z', ...partial }; }

beforeEach(async () => {
  SyncEngine.stop();
  for (const k of Object.keys(store)) delete store[k];
  authState.uid = A; gate.armed = false;
  await Promise.all([db.sync_queue.clear(), db.matches.clear(), db.match_events.clear(), db.teams.clear(), db.tournaments.clear(), db.grounds.clear(), db.app_metadata.clear(), db.user_profile.clear()]);
  resetLocalOwnerScope(); clearCareerPlayersCache();
  vi.spyOn(SyncEngine, 'getAuthenticatedSession').mockImplementation(async () => authState.uid ? { provider: 'firebase' as const, uid: authState.uid, token: 't' } : null);
  vi.spyOn(SyncEngine, 'checkServerReachability').mockResolvedValue(true);
  vi.spyOn(SyncEngine, 'scheduleSync').mockImplementation(() => {});
  vi.stubGlobal('navigator', { onLine: true });
});
afterEach(() => { SyncEngine.stop(); vi.unstubAllGlobals(); resetLocalOwnerScope(); });


describe('Bug Hunt 8 sync fixes', () => {
  it('S1 foreign team payload + guest provenance is HELD, not executed/re-stamped', async () => {
    await db.sync_queue.put(op({ clientOpId: 'op1', operationType: 'UPSERT_TEAM', entityId: 'team_b', userId: null,
      payload: { id: 'team_b', userId: B, name: 'B Team', players: [], createdAt: old, updatedAt: old } }));
    await SyncEngine.syncNow();
    expect(store['teams']?.['team_b']).toBeUndefined();
    expect(await db.sync_queue.get('op1')).toBeTruthy();
  });

  it('S3 saveTournament stamps updatedAt + PENDING; S2 newer op cancels stale FAILED', async () => {
    const t: any = { id: 'tr1', userId: A, name: 'Cup', format: 'league', teams: ['X', 'Y'], fixtures: [], leagueMeetings: 1, matchOvers: 20,
      createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' };
    await db.sync_queue.put(op({ clientOpId: 'op_old', operationType: 'UPSERT_TOURNAMENT', entityId: 'tr1', userId: A,
      status: 'FAILED', retryCount: 5, lastAttemptAt: old, payload: { ...t, fixtures: [] } }));
    await FeatureHubRepository.saveTournament({ ...t, fixtures: [{ id: 'f1', winner: 'X' }] });
    const saved = await db.tournaments.get('tr1');
    expect(saved?.updatedAt).not.toBe('2026-12-01T00:00:00.000Z');
    expect((saved as any)?.syncStatus).toBe('PENDING');
    // stale FAILED row cancelled at queue time
    expect(await db.sync_queue.get('op_old')).toBeUndefined();
  });

  it('S2 stale FAILED sharing delta cancelled by newer sharing op', async () => {
    await db.sync_queue.put(op({ clientOpId: 'op_share_old', operationType: 'UPSERT_MATCH_SHARING', entityId: 'm1', userId: A,
      status: 'FAILED', retryCount: 5, lastAttemptAt: old,
      payload: { id: 'm1', ownerUid: A, scorerUids: ['uid_x'], activeScorerUid: null, updatedAt: old,
        sharingDelta: { baseScorerUids: [], claimTouched: false, claimOnly: false } } }));
    await SyncEngine.queueMutation('UPSERT_MATCH_SHARING',
      { id: 'm1', ownerUid: A, scorerUids: [], activeScorerUid: null, updatedAt: new Date().toISOString(),
        sharingDelta: { baseScorerUids: ['uid_x'], claimTouched: false, claimOnly: false } }, 'm1');
    expect(await db.sync_queue.get('op_share_old')).toBeUndefined();
  });

  it('S4 permission park revives under a different sign-in only', async () => {
    await db.sync_queue.put(op({ clientOpId: 'op_park', operationType: 'UPSERT_TEAM', entityId: 'team_p', userId: null,
      status: 'FAILED', retryCount: 5, lastAttemptAt: old, errorCode: 'permission-denied',
      errorMessage: 'Missing or insufficient permissions.', parkedUnderUid: A,
      payload: { id: 'team_p', name: 'Parked', players: [], createdAt: old, updatedAt: old } }));
    expect(await SyncEngine.autoReviveFailedOps(A)).toBe(0);
    expect(await SyncEngine.autoReviveFailedOps(B)).toBe(1);
    expect((await db.sync_queue.get('op_park'))?.status).toBe('PENDING');
  });

  it('S1 ground created signed-in stamps userId, hidden from B, not claimed by B', async () => {
    setLocalOwnerUid(A);
    const g = await GroundRepository.saveGround({ name: 'Alpha Field', latitude: 23.8, longitude: 90.4 });
    expect((g as any).userId).toBe(A);
    setLocalOwnerUid(B);
    expect((await GroundRepository.getAllGrounds()).map((x) => x.id)).not.toContain(g.id);
    authState.uid = B;
    await FirebaseAuthService.claimGuestRecords(B);
    expect((await db.grounds.get(g.id) as any)?.userId).toBe(A);
  });

  it('S1 coalesce + opposite-cancel never destroy another account held ops', async () => {
    await db.sync_queue.put(op({ clientOpId: 'op_b_team', operationType: 'UPSERT_TEAM', entityId: 'team1', userId: B,
      payload: { id: 'team1', userId: B, name: 'B version', players: [], createdAt: old, updatedAt: old } }));
    authState.uid = A;
    await SyncEngine.queueMutation('UPSERT_TEAM', { id: 'team1', userId: A, name: 'A version', players: [], createdAt: old, updatedAt: new Date().toISOString() }, 'team1');
    const rows = await db.sync_queue.where('entityId').equals('team1').toArray();
    expect(rows).toHaveLength(2);
    expect(rows.some((r) => r.clientOpId === 'op_b_team' && r.payload.name === 'B version')).toBe(true);
    await db.sync_queue.put(op({ clientOpId: 'op_b_up', operationType: 'UPSERT_TEAM', entityId: 'team2', userId: B,
      payload: { id: 'team2', userId: B, name: 'B2', players: [] } }));
    await SyncEngine.queueMutation('DELETE_TEAM', { id: 'team2' }, 'team2');
    expect(await db.sync_queue.get('op_b_up')).toBeTruthy();
  });

  it('S6 retryFailed + conflicts scoped to current uid', async () => {
    await db.sync_queue.put(op({ clientOpId: 'op_b_failed', operationType: 'UPSERT_TEAM', entityId: 'team_b', userId: B,
      status: 'FAILED', retryCount: 5, lastAttemptAt: old, autoReviveAts: [new Date().toISOString()],
      payload: { id: 'team_b', userId: B, name: 'B Team', players: [] } }));
    await db.teams.put({ id: 'team_b_local_conflict_1', userId: B, name: 'B Secret (Local Conflict)', captain: '', manager: '', players: [], createdAt: old, syncStatus: 'CONFLICT' } as any);
    authState.uid = A; setLocalOwnerUid(A);
    const conflicts = await SyncEngine.listConflicts();
    expect(conflicts.map((c) => c.name)).not.toContain('B Secret');
    await SyncEngine.retryFailed();
    const row = await db.sync_queue.get('op_b_failed');
    expect(row?.status).toBe('FAILED');
    expect(await SyncEngine.resolveConflict('team_b_local_conflict_1', 'team', 'keep-remote')).toBe(false);
    expect(await db.teams.get('team_b_local_conflict_1')).toBeTruthy();
  });

  it('S6 career cache + home counts + ground stats scoped', async () => {
    const mk = (id: string, userId: string, playerName: string) => ({
      id, userId, teamA: 'HUNGRY XI', teamB: 'PASASH', tossWinner: 'HUNGRY XI', tossDecision: 'BAT', totalOvers: 20,
      status: 'COMPLETED', currentInnings: 2, targetScore: 0, groundId: 'g1', venue: 'Alpha Field',
      firstInnings: { inningsNumber: 1, team: 'HUNGRY XI', bowlingTeam: 'PASASH', totalRuns: 60, totalWickets: 0, totalBalls: 30, oversString: '5.0',
        wideRuns: 0, nbRuns: 0, byeRuns: 0, lbRuns: 0, penaltyRuns: 0, penaltyRunsAgainst: 0,
        players: [{ id: `p-${playerName}`, name: playerName, battingHand: 'Right', runs: 60, balls: 30, fours: 0, sixes: 0, dotBalls: 0, ballLog: [], bowlersFaced: {}, runsVsBowler: {}, isDismissed: true }],
        bowlers: [], fallOfWickets: [], pastPartnerships: [], currentPartnership: { batter1: '', batter2: '', runs: 0, balls: 0 }, thisOverLog: [], strikerIdx: 0, nonStrikerIdx: 1, currentBowlerIdx: 0, nextPlayerIdx: 2, lastCompletedOverBowlerIdx: -1, isOverComplete: false, isFreeHit: false },
      createdAt: old, updatedAt: old,
    });
    await db.matches.bulkPut([mk('ma', A, 'ALPHA'), mk('mb', B, 'BETA')] as any);
    await db.teams.bulkPut([{ id: 'ta', userId: A, name: 'TA', captain: '', manager: '', players: [], createdAt: old },
      { id: 'tb', userId: B, name: 'TB', captain: '', manager: '', players: [], createdAt: old }] as any);
    await db.grounds.put({ id: 'g1', userId: A, name: 'Alpha Field', latitude: 1, longitude: 1, createdAt: old, updatedAt: old } as any);
    setLocalOwnerUid(A);
    const first = await loadCareerPlayers();
    expect(first.map((p) => p.name)).toContain('ALPHA');
    setLocalOwnerUid(B);
    const second = await loadCareerPlayers();
    expect(second.map((p) => p.name)).toContain('BETA');
    expect(second.map((p) => p.name)).not.toContain('ALPHA');
    expect(await MatchRepository.countMatches()).toBe(1);
    expect(await FeatureHubRepository.countTeams()).toBe(1);
    setLocalOwnerUid(A);
    const stats = await GroundRepository.getGroundStats('g1');
    expect(stats.totalMatches).toBe(1);
  });

  it('S5 stale delete stands down against newer remote; deletedAt stamped at queue', async () => {
    store['matches'] = { m1: { id: 'm1', userId: A, updatedAt: new Date().toISOString(),
      scorecard_data: { id: 'm1', userId: A, teamA: 'X', teamB: 'Y', status: 'ONGOING', updatedAt: new Date().toISOString(), createdAt: old } } };
    await db.sync_queue.put(op({ clientOpId: 'op_del_old', operationType: 'DELETE_MATCH', entityId: 'm1', userId: A,
      status: 'FAILED', retryCount: 5, lastAttemptAt: old, payload: { id: 'm1', deletedAt: old } }));
    await SyncEngine.syncNow();
    expect(store['matches']?.['m1']).toBeTruthy();
    await SyncEngine.queueMutation('DELETE_TEAM', { id: 'team_x' }, 'team_x');
    const del = await db.sync_queue.where('entityId').equals('team_x').first();
    expect(typeof del?.payload?.deletedAt).toBe('string');
  });

  it('S7 held-only snapshot: pendingCount excludes held, state not PENDING', async () => {
    await db.sync_queue.put(op({ clientOpId: 'op_held', operationType: 'UPSERT_TEAM', entityId: 'team_b', userId: B,
      payload: { id: 'team_b', userId: B, name: 'B', players: [] } }));
    const snaps: any[] = [];
    const un = SyncEngine.subscribe((s) => snaps.push(s));
    await vi.waitFor(() => expect(snaps.some((s) => s.heldCount >= 1)).toBe(true));
    un();
    const snap = snaps[snaps.length - 1];
    expect(snap.pendingCount).toBe(0);
    expect(snap.heldCount).toBe(1);
    expect(snap.state).not.toBe('PENDING');
  });

  it('S7 draft tournament hold counts held, not pending', async () => {
    await db.sync_queue.put(op({ clientOpId: 'op_draft', operationType: 'UPSERT_TOURNAMENT', entityId: 'tr_d', userId: A,
      payload: { id: 'tr_d', userId: A, name: 'Draft', teams: ['Only'], fixtures: [] } }));
    const snaps: any[] = [];
    const un = SyncEngine.subscribe((s) => snaps.push(s));
    await vi.waitFor(() => expect(snaps.some((s) => s.heldCount >= 1)).toBe(true));
    un();
    const snap = snaps[snaps.length - 1];
    expect(snap.pendingCount).toBe(0);
    expect(snap.heldCount).toBe(1);
  });

  it('S7 trigger during in-flight sync drains after it finishes', async () => {
    (SyncEngine.scheduleSync as any).mockRestore();
    vi.spyOn(SyncEngine, 'getAuthenticatedSession').mockResolvedValue({ provider: 'firebase', uid: A, token: 't' });
    vi.spyOn(SyncEngine, 'checkServerReachability').mockResolvedValue(true);
    vi.stubGlobal('navigator', { onLine: true });
    const payload = { id: 'm_gate', userId: A, teamA: 'X', teamB: 'Y', tossWinner: 'X', tossDecision: 'BAT', totalOvers: 20,
      status: 'ONGOING', currentInnings: 1, targetScore: null, venue: 'V', result: null, isPublic: false, createdAt: old, updatedAt: old };
    await db.sync_queue.put(op({ clientOpId: 'op_gate', operationType: 'UPSERT_MATCH', entityId: 'm_gate', userId: A, payload }));
    let release!: () => void;
    gate.promise = new Promise<void>((r) => { release = r; });
    const entered = new Promise<void>((r) => { gate.entered = r; });
    gate.armed = true;
    const run = SyncEngine.syncNow();
    await entered;
    await SyncEngine.queueMutation('UPSERT_TEAM', { id: 'team_mid', name: 'Mid', players: [], createdAt: old, updatedAt: old }, 'team_mid');
    await new Promise((r) => setTimeout(r, 700));
    release();
    await run;
    await vi.waitFor(async () => {
      expect(await db.sync_queue.where('entityId').equals('team_mid').first()).toBeUndefined();
    }, { timeout: 5000 });
    expect(store['teams']?.['team_mid']).toBeTruthy();
    SyncEngine.stop();
  }, 15000);
});
