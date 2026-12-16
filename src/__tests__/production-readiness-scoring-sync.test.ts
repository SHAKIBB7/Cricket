/**
 * Production Readiness Audit 2026-12-16 — Phase 1 (scoring + sync).
 * Probe-proven pins: every test here failed on v2.3.73.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { EventSourcedMatchEngine } from '../domain/cricket/match-engine/EventSourcedMatchEngine';
import { DotBallAnalytics } from '../domain/cricket/analytics/DotBallAnalytics';
import { historicalBallEditPrefill } from '../components/modals/HistoricalBallEditModal';
import { outModalConfirmRuns } from '../components/modals/OutModal';
import { db } from '../infrastructure/database/dexie-db';
import { SyncEngine } from '../infrastructure/sync/SyncEngine';
import { FirebaseAuthService } from '../infrastructure/auth/FirebaseAuthService';
import { GoogleDriveService } from '../infrastructure/storage/GoogleDriveService';
import {
  isValidBackupMatch,
  validatePulledEvents,
} from '../infrastructure/storage/backupRecords';

function makeEngine(totalOvers = 20, id = 'pra_match') {
  return new EventSourcedMatchEngine({
    id,
    teamA: 'Alpha',
    teamB: 'Beta',
    tossWinner: 'Alpha',
    tossDecision: 'Batting',
    totalOvers,
    strikerName: 'A1',
    nonStrikerName: 'A2',
    bowlerName: 'B1',
  } as any);
}

function balls(engine: EventSourcedMatchEngine, n: number, runs = 1) {
  for (let i = 0; i < n; i++) engine.scoreBall({ runsScored: runs });
}

/** Score whole overs, rotating to a fresh bowler each over. */
function overs(engine: EventSourcedMatchEngine, count: number, runsPerBall = 1, startBowler = 1) {
  for (let o = 0; o < count; o++) {
    if (o > 0 || engine.currentInnings.totalBalls > 0) {
      engine.changeBowler(`B${startBowler + o}`);
    }
    balls(engine, 6, runsPerBall);
  }
}

describe('A1 historical edit prefill reads payload.ballInput', () => {
  it('preserves dismissed batter, fielder, incoming batter and hand', () => {
    const prefill = historicalBallEditPrefill({
      runsScored: 1,
      isWicket: true,
      dismissalType: 'Run Out',
      ballInput: {
        runsScored: 1,
        isWicket: true,
        dismissalType: 'Run Out',
        isStrikerOut: false,
        fielderName: 'Fielder One',
        newBatsmanName: 'Incoming One',
        newBatsmanHand: 'Left-hand Batsman',
      },
    } as any);
    expect(prefill.isStrikerOut).toBe(false);
    expect(prefill.fielderName).toBe('Fielder One');
    expect(prefill.newBatsmanName).toBe('Incoming One');
    expect(prefill.newBatsmanHand).toBe('Left-hand Batsman');
  });

  it('top-level fields (post-edit payloads) still win when present', () => {
    const prefill = historicalBallEditPrefill({
      runsScored: 2,
      isWicket: true,
      dismissalType: 'Caught',
      isStrikerOut: true,
      fielderName: 'Top Fielder',
      newBatsmanName: 'Top Incoming',
      ballInput: { runsScored: 2, isWicket: true, fielderName: 'Old', newBatsmanName: 'Old' },
    } as any);
    expect(prefill.fielderName).toBe('Top Fielder');
    expect(prefill.newBatsmanName).toBe('Top Incoming');
  });
});

describe('A2/A3 undo after complete, completeMatch re-derive, terminal guards', () => {
  function completedChase() {
    const engine = makeEngine(2, 'pra_complete');
    balls(engine, 6, 1); // 6
    engine.changeBowler('B2');
    balls(engine, 6, 1); // 12, target 13
    engine.startSecondInnings('C1', 'C2', 'D1');
    balls(engine, 6, 2); // 12
    engine.changeBowler('D2');
    engine.scoreBall({ runsScored: 1 }); // 13 — chase won
    engine.completeMatch();
    return engine;
  }

  it('undo after completion prunes MATCH_COMPLETED and reopens the match', () => {
    const engine = completedChase();
    expect(engine.status).toBe('COMPLETED');
    expect(engine.undo()).toBe(true);
    expect(engine.status).not.toBe('COMPLETED');
    expect(engine.events.some((e) => e.type === 'MATCH_COMPLETED')).toBe(false);
    expect(engine.secondInnings?.totalRuns).toBe(12);
    // Replay of the pruned log agrees with the live state.
    const replayed = EventSourcedMatchEngine.fromEvents(engine.events);
    expect(replayed.status).not.toBe('COMPLETED');
    expect(replayed.secondInnings?.totalRuns).toBe(12);
    // And the match can be finished again.
    engine.scoreBall({ runsScored: 1 });
    engine.completeMatch();
    expect(engine.status).toBe('COMPLETED');
    expect(engine.events.filter((e) => e.type === 'MATCH_COMPLETED')).toHaveLength(1);
  });

  it('undo after completion also works on the replay fallback (no snapshots)', () => {
    const engine = completedChase();
    (engine as any).snapshots = [];
    expect(engine.undo()).toBe(true);
    expect(engine.status).not.toBe('COMPLETED');
    expect(engine.events.some((e) => e.type === 'MATCH_COMPLETED')).toBe(false);
    expect(engine.secondInnings?.totalRuns).toBe(12);
  });

  it('completeMatch re-derives: a mid-chase match is not forced COMPLETED', () => {
    const engine = makeEngine(20, 'pra_rederive');
    engine.firstInnings.totalRuns = 100;
    engine.startSecondInnings('C1', 'C2', 'D1');
    balls(engine, 6, 1);
    const card = engine.completeMatch();
    expect(engine.status).not.toBe('COMPLETED');
    expect(card.status).not.toBe('COMPLETED');
    expect(engine.events.some((e) => e.type === 'MATCH_COMPLETED')).toBe(false);
  });

  it('terminal-state guards refuse every mutator after completion', () => {
    const engine = completedChase();
    const runsBefore = engine.secondInnings!.totalRuns;
    const eventsBefore = engine.events.length;
    engine.scoreBall({ runsScored: 4 });
    expect(engine.changeBowler('D9').success).toBe(false);
    engine.swapStrike();
    expect(engine.retirePlayer(true, 'Retire Out')).toBe(false);
    engine.awardPenaltyRuns(5, true, 'test');
    engine.applyDlsTarget(50, 10);
    engine.resetDls();
    expect(engine.secondInnings!.totalRuns).toBe(runsBefore);
    expect(engine.events.length).toBe(eventsBefore);
    expect(engine.status).toBe('COMPLETED');
  });

  it('editing the winning ball into a dot reopens the match (no false completion)', () => {
    const engine = completedChase();
    const chaseBalls = engine.events.filter(
      (e) => e.type === 'BALL_SCORED' && (e.payload.inningsNumber ?? 1) === 2,
    );
    const ok = engine.editHistoricalBall(chaseBalls.length - 1, 2, { runsScored: 0 });
    expect(ok).toBe(true);
    expect(engine.status).not.toBe('COMPLETED');
    expect(engine.events.some((e) => e.type === 'MATCH_COMPLETED')).toBe(false);
    expect(engine.secondInnings?.totalRuns).toBe(12);
  });
});

describe('A4 DLS conclude from frozen cumulative resource', () => {
  function dlsChase() {
    const engine = makeEngine(20, 'pra_dls');
    // First innings 160 allotted overs used, event-sourced so
    // replay reproduces it: 40 fours + 80 dots.
    for (let o = 0; o < 20; o++) {
      if (o > 0) engine.changeBowler(`B${o + 1}`);
      for (let b = 0; b < 6; b++) {
        engine.scoreBall({ runsScored: o * 6 + b < 40 ? 4 : 0 });
      }
    }
    expect(engine.firstInnings.totalRuns).toBe(160);
    engine.startSecondInnings('C1', 'C2', 'D1');
    overs(engine, 5, 1, 1); // 30 balls, 30 runs, 0 wkts
    return engine;
  }

  it('apply freezes R1/R2/G50 and conclude uses the frozen R2, not a scratch recompute', () => {
    const engine = dlsChase();
    engine.applyDlsTarget(123, 15);
    expect(engine.advancedSettings.dlsTeam1ResourcePct).toBeCloseTo(56.6, 1);
    expect(engine.advancedSettings.dlsTeam2ResourcePct).toBeCloseTo(43.5, 1);
    expect(engine.advancedSettings.dlsG50).toBeGreaterThan(0);
    // Five more overs, losing 5 wickets (one per over).
    for (let o = 0; o < 5; o++) {
      engine.changeBowler(`D${10 + o}`);
      balls(engine, 5, 1);
      engine.scoreBall({
        runsScored: 0,
        isWicket: true,
        dismissalType: 'Bowled',
        newBatsmanName: `C${10 + o}`,
      });
    }
    expect(engine.secondInnings?.totalBalls).toBe(60);
    expect(engine.secondInnings?.totalWickets).toBe(5);
    const outcome = engine.concludeMatchWithDls();
    // Frozen: used = 43.5 − resource(5ov,5wk)=14.3 → 29.2;
    // par = floor(160 × 29.2 / 56.6) = 82. A scratch recompute
    // revalues the interruption at 5 wickets and gives par 92.
    expect(engine.advancedSettings.dlsParScore).toBe(82);
    expect(outcome.isCompleted).toBe(true);
  });

  it('a second interruption accumulates resource loss from the frozen R2', () => {
    const engine = dlsChase();
    engine.applyDlsTarget(123, 15);
    for (let o = 0; o < 5; o++) {
      engine.changeBowler(`D${10 + o}`);
      balls(engine, 5, 1);
      engine.scoreBall({
        runsScored: 0,
        isWicket: true,
        dismissalType: 'Bowled',
        newBatsmanName: `C${10 + o}`,
      });
    }
    // Second rain break: 15 → 12 overs at 10 overs bowled, 5 wkts.
    // Cumulative R2 = 43.5 − (resource(5,5) − resource(2,5))
    //               = 43.5 − (14.3 − 5.72) = 34.92
    // Target = floor(160 × 34.92 / 56.6) + 1 = 99, whatever
    // scratch target the caller passed.
    engine.applyDlsTarget(110, 12);
    expect(engine.advancedSettings.dlsTeam2ResourcePct).toBeCloseTo(34.92, 1);
    expect(engine.targetScore).toBe(99);
    // Replay reproduces the frozen state exactly.
    const replayed = EventSourcedMatchEngine.fromEvents(engine.events);
    expect(replayed.targetScore).toBe(99);
    expect(replayed.advancedSettings.dlsTeam2ResourcePct).toBeCloseTo(34.92, 1);
  });

  it('resetDls clears the frozen resource and target is inn1 + 1 even for 0 all out', () => {
    const engine = makeEngine(20, 'pra_dls_reset');
    engine.firstInnings.totalRuns = 0;
    engine.startSecondInnings('C1', 'C2', 'D1');
    engine.applyDlsTarget(1, 15);
    engine.resetDls();
    expect(engine.targetScore).toBe(1);
    expect(engine.advancedSettings.dlsTeam2ResourcePct).toBeUndefined();
    expect(engine.advancedSettings.dlsApplied).toBe(false);
  });
});

describe('A5 OutModal runs gate + engine defensive zero', () => {
  it('confirm runs are gated by dismissal type', () => {
    expect(outModalConfirmRuns('Run Out', 2)).toBe(2);
    expect(outModalConfirmRuns('Obstructing the Field', 1)).toBe(1);
    expect(outModalConfirmRuns('Bowled', 2)).toBe(0);
    expect(outModalConfirmRuns('Caught', 3)).toBe(0);
  });

  it('engine zeroes runs on a legal delivery for Bowled/Caught/LBW/Stumped/Hit Wicket', () => {
    for (const dismissalType of ['Bowled', 'Caught', 'LBW', 'Stumped', 'Hit Wicket'] as const) {
      const engine = makeEngine(20, `pra_zero_${dismissalType}`);
      engine.scoreBall({
        runsScored: 2,
        isWicket: true,
        dismissalType,
        fielderName: 'F1',
        newBatsmanName: 'A3',
      });
      expect(engine.firstInnings.totalRuns).toBe(0);
      expect(engine.firstInnings.totalWickets).toBe(1);
    }
  });

  it('engine keeps completed runs for Run Out and extras runs for wide+stumped', () => {
    const runOut = makeEngine(20, 'pra_zero_ro');
    runOut.scoreBall({
      runsScored: 2,
      isWicket: true,
      dismissalType: 'Run Out',
      fielderName: 'F1',
      newBatsmanName: 'A3',
    });
    expect(runOut.firstInnings.totalRuns).toBe(2);

    const wideStumped = makeEngine(20, 'pra_zero_ws');
    wideStumped.scoreBall({
      runsScored: 1,
      isWide: true,
      isWicket: true,
      dismissalType: 'Stumped',
      fielderName: 'WK',
      newBatsmanName: 'A3',
    });
    // wide penalty (1) + 1 additional wide run
    expect(wideStumped.firstInnings.totalRuns).toBe(2);
  });
});

describe('A7 MoM fielder payload.ballInput fallback', () => {
  it('fielding credit is read from ballInput when top level has no fielderName', async () => {
    const { ManOfTheMatchEngine } = await import(
      '../domain/cricket/analytics/ManOfTheMatchEngine'
    );
    const engine = makeEngine(2, 'pra_mom');
    engine.scoreBall({
      runsScored: 0,
      isWicket: true,
      dismissalType: 'Caught',
      fielderName: 'Catch Hero',
      newBatsmanName: 'A3',
    });
    balls(engine, 5, 0);
    engine.changeBowler('B2');
    balls(engine, 6, 0);
    engine.startSecondInnings('C1', 'C2', 'D1');
    balls(engine, 6, 1);
    engine.changeBowler('D2');
    balls(engine, 6, 1);
    engine.completeMatch();
    const card: any = engine.toScorecard();
    // Strip the structured fielder sources so only the event log
    // (ballInput.fielderName) can credit the catch.
    for (const inn of [card.firstInnings, card.secondInnings]) {
      for (const p of inn.players) {
        delete p.fielderName;
        if (p.dismissalText) p.dismissalText = 'Caught';
      }
      for (const f of inn.fallOfWickets) {
        delete f.fielder;
        f.dismissal = 'Caught';
      }
    }
    const result: any = ManOfTheMatchEngine.evaluateMatch(
      card.firstInnings,
      card.secondInnings,
      { events: engine.events, match: card },
    );
    const hero = (result?.allCandidates || []).find(
      (c: any) => c.playerName === 'Catch Hero',
    );
    expect(hero).toBeTruthy();
    expect(hero.stats.catches).toBeGreaterThanOrEqual(1);
  });
});

describe('A8 split-over bowler restriction + dot attribution', () => {
  it('a bowler who bowled part of the previous over cannot bowl the next', () => {
    const engine = makeEngine(20, 'pra_split');
    balls(engine, 3, 0); // B1 bowls half the over
    engine.changeBowler('B2'); // injury change mid-over
    balls(engine, 3, 0); // B2 finishes over 1
    expect(engine.validateBowlerSelection('B1').allowed).toBe(false);
    expect(engine.validateBowlerSelection('B2').allowed).toBe(false);
    expect(engine.validateBowlerSelection('B3').allowed).toBe(true);
    expect(engine.changeBowler('B1').success).toBe(false);
  });

  it('a replaced bowler cannot return in the same over', () => {
    const engine = makeEngine(20, 'pra_split2');
    balls(engine, 3, 0);
    engine.changeBowler('B2');
    expect(engine.validateBowlerSelection('B1').allowed).toBe(false);
    expect(engine.validateBowlerSelection('B2').allowed).toBe(true);
  });

  it('partial-over dots are attributed per stamped bowler, not the current bowler', () => {
    const inn: any = {
      totalBalls: 5,
      currentBowlerIdx: 1,
      thisOverLog: ['0', '0', '1', '0', 'W'],
      thisOverBowlerIdxs: [0, 0, 0, 1, 1],
    };
    expect(DotBallAnalytics.partialOverLogForBowler(inn, 0)).toEqual(['0', '0', '1']);
    expect(DotBallAnalytics.partialOverLogForBowler(inn, 1)).toEqual(['0', 'W']);
    expect(DotBallAnalytics.partialOverLogForBowler(inn, 2)).toBeUndefined();
  });
});

// ── Sync ────────────────────────────────────────────────────────────

async function clearSyncTables() {
  await Promise.all([
    db.sync_queue.clear(),
    db.matches.clear(),
    db.teams.clear(),
    db.tournaments.clear(),
    db.grounds.clear(),
    db.match_events.clear(),
    db.app_metadata.clear(),
  ]);
}

describe('B2 guest coalesce only matches guest rows', () => {
  beforeEach(clearSyncTables);

  it('a guest op never coalesces into or cancels a signed-in user op', async () => {
    await db.sync_queue.put({
      clientOpId: 'op_owner',
      operationType: 'UPSERT_MATCH',
      entityId: 'm_guest_coalesce',
      payload: { id: 'm_guest_coalesce', userId: 'user_a', teamA: 'Owner' },
      status: 'PENDING',
      retryCount: 0,
      createdAt: new Date().toISOString(),
      userId: 'user_a',
    } as any);
    // Guest queueing (no auth session in tests, no payload owner).
    await SyncEngine.queueMutation(
      'UPSERT_MATCH',
      { id: 'm_guest_coalesce', teamA: 'Guest' },
      'm_guest_coalesce',
    );
    const rows = await db.sync_queue.where('entityId').equals('m_guest_coalesce').toArray();
    expect(rows).toHaveLength(2);
    const ownerRow = rows.find((r) => r.clientOpId === 'op_owner');
    expect((ownerRow?.payload as any).teamA).toBe('Owner');
    expect(ownerRow?.userId).toBe('user_a');
  });
});

describe('B3 keep-remote cancels the queued upsert', () => {
  beforeEach(clearSyncTables);

  it('the primary queued UPSERT is cancelled so it cannot overwrite the remote', async () => {
    await db.matches.put({
      id: 'm_keep_remote',
      teamA: 'Alpha',
      teamB: 'Beta',
      syncStatus: 'PENDING',
      updatedAt: new Date().toISOString(),
    } as any);
    await db.matches.put({
      id: 'm_keep_remote_local_conflict_123',
      teamA: 'Alpha (Local Conflict)',
      teamB: 'Beta',
      syncStatus: 'CONFLICT',
      isConflictBranch: true,
      updatedAt: new Date().toISOString(),
    } as any);
    await db.sync_queue.put({
      clientOpId: 'op_keep_remote',
      operationType: 'UPSERT_MATCH',
      entityId: 'm_keep_remote',
      payload: { id: 'm_keep_remote', teamA: 'Local edit' },
      status: 'PENDING',
      retryCount: 0,
      createdAt: new Date().toISOString(),
      userId: null,
    } as any);
    const ok = await SyncEngine.resolveConflict(
      'm_keep_remote_local_conflict_123',
      'match',
      'keep-remote',
    );
    expect(ok).toBe(true);
    expect(await db.matches.get('m_keep_remote_local_conflict_123')).toBeUndefined();
    const rows = await db.sync_queue.where('entityId').equals('m_keep_remote').toArray();
    expect(rows.filter((r) => r.operationType === 'UPSERT_MATCH')).toHaveLength(0);
    expect((await db.matches.get('m_keep_remote'))?.syncStatus).toBe('SYNCED');
  });
});

describe('B4 executor throws when it wrote nowhere', () => {
  it('unknown operation type throws instead of acking', async () => {
    await expect(
      (SyncEngine as any).executeRemoteOperation(
        {
          clientOpId: 'op_unknown',
          operationType: 'UPSERT_WHATEVER',
          entityId: 'x',
          payload: { id: 'x' },
          status: 'PENDING',
          retryCount: 0,
          createdAt: new Date().toISOString(),
        },
        { uid: 'user_a', provider: 'firebase', token: null },
      ),
    ).rejects.toThrow();
  });

  it('a delete with no id throws instead of acking', async () => {
    await expect(
      (SyncEngine as any).executeRemoteOperation(
        {
          clientOpId: 'op_noid',
          operationType: 'DELETE_MATCH',
          payload: {},
          status: 'PENDING',
          retryCount: 0,
          createdAt: new Date().toISOString(),
        },
        { uid: 'user_a', provider: 'firebase', token: null },
      ),
    ).rejects.toThrow();
  });
});

describe('B5 claimGuestRecords skips conflict/LOCAL_ONLY and restamps', () => {
  beforeEach(clearSyncTables);

  it('conflict branches and LOCAL_ONLY records are not claimed; claimed rows restamp', async () => {
    const old = '2020-01-01T00:00:00.000Z';
    await db.matches.bulkPut([
      { id: 'm_guest_ok', teamA: 'A', teamB: 'B', syncStatus: 'PENDING', createdAt: old, updatedAt: old },
      { id: 'm_guest_local_conflict_9', teamA: 'A (Local Conflict)', teamB: 'B', syncStatus: 'CONFLICT', isConflictBranch: true, createdAt: old, updatedAt: old },
      { id: 'm_guest_local_only', teamA: 'A', teamB: 'B', syncStatus: 'LOCAL_ONLY', createdAt: old, updatedAt: old },
    ] as any);
    const result = await FirebaseAuthService.claimGuestRecords('user_claim');
    expect(result.matchesClaimed).toBe(1);
    const claimed = await db.matches.get('m_guest_ok');
    expect(claimed?.userId).toBe('user_claim');
    expect(Date.parse(claimed!.updatedAt)).toBeGreaterThan(Date.parse(old));
    expect((await db.matches.get('m_guest_local_conflict_9'))?.userId).toBeFalsy();
    expect((await db.matches.get('m_guest_local_only'))?.userId).toBeFalsy();
    const queued = await db.sync_queue.toArray();
    expect(queued.map((r) => r.entityId)).toEqual(['m_guest_ok']);
  });
});

describe('B6/B7/B8 pull guards', () => {
  it('event batch with a mismatched matchId is rejected', () => {
    const verdict = validatePulledEvents(
      [
        {
          eventId: 'ev1',
          matchId: 'other_match',
          type: 'BALL_SCORED',
          payload: {},
          version: 1,
          timestamp: 1,
        },
      ],
      'm_expected',
    );
    expect(verdict.ok).toBe(false);
  });

  it('embedded events with a mismatched matchId fail the match guard', () => {
    expect(
      isValidBackupMatch({
        id: 'm_embedded',
        teamA: 'A',
        teamB: 'B',
        events: [
          { eventId: 'ev1', matchId: 'other', type: 'BALL_SCORED', payload: {}, version: 1, timestamp: 1 },
        ],
      }),
    ).toBe(false);
  });

  it('hasUnsyncedLocalChanges / hasPendingDelete fail closed on a queue read error', async () => {
    const spy = vi
      .spyOn(db.sync_queue, 'where')
      .mockImplementation(() => {
        throw new Error('dexie down');
      });
    try {
      await expect(
        (SyncEngine as any).hasUnsyncedLocalChanges('m_x', 'SYNCED'),
      ).resolves.toBe(true);
      await expect((SyncEngine as any).hasPendingDelete('m_x')).resolves.toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('pull cursor is clamped to now + overlap, on write and on read', async () => {
    await clearSyncTables();
    const future = Date.now() + 365 * 24 * 3600 * 1000;
    await (SyncEngine as any).writePullCursor('pra-scope', 'user_a', null, future, true);
    const cursor = await (SyncEngine as any).readPullCursor('pra-scope', 'user_a', null);
    expect(cursor.stampMs).toBeLessThanOrEqual(Date.now() + 120_000);
    // A pre-poisoned cursor row is repaired on read too.
    await db.app_metadata.put({
      key: 'pull_cursor_v1:pra-poisoned',
      value: { uid: 'user_a', stampMs: future, atMs: Date.now(), fullPullAtMs: Date.now(), cyclesSinceFull: 0 },
      updatedAt: new Date().toISOString(),
    } as any);
    const repaired = await (SyncEngine as any).readPullCursor('pra-poisoned', 'user_a', null);
    expect(repaired.stampMs).toBeLessThanOrEqual(Date.now() + 120_000);
  });
});

describe('B1 tombstone uid scope', () => {
  it('a tombstone stamped for another uid does not apply to this session', () => {
    const ls = new Map<string, string>();
    (globalThis as any).localStorage = {
      getItem: (k: string) => ls.get(k) ?? null,
      setItem: (k: string, v: string) => void ls.set(k, v),
      removeItem: (k: string) => void ls.delete(k),
    };
    ls.set('csp_db_cleared_at', JSON.stringify({ at: Date.now(), uid: 'user_other' }));
    expect((SyncEngine as any).readDbClearedTombstone('user_a')).toBeNull();
    ls.set('csp_db_cleared_at', JSON.stringify({ at: Date.now(), uid: 'user_a' }));
    const own = (SyncEngine as any).readDbClearedTombstone('user_a');
    expect(own?.ms).toBeGreaterThan(0);
    expect(own?.canDelete).toBe(true);
    // Legacy numeric tombstone: suppresses restore, never deletes.
    ls.set('csp_db_cleared_at', String(Date.now()));
    const legacy = (SyncEngine as any).readDbClearedTombstone('user_a');
    expect(legacy?.ms).toBeGreaterThan(0);
    expect(legacy?.canDelete).toBe(false);
  });
});

describe('B9 Drive restore guards equal the file path', () => {
  beforeEach(clearSyncTables);

  it('rejects a non-numeric schemaVersion', async () => {
    await expect(
      GoogleDriveService.restoreToIndexedDb({
        app: 'Cric Scorer Pro',
        schemaVersion: '3',
        matches: [],
        teams: [],
        tournaments: [],
        grounds: [],
        matchEvents: [],
      } as any),
    ).rejects.toThrow(/schema/i);
  });

  it('rejects a missing app signature', async () => {
    await expect(
      GoogleDriveService.restoreToIndexedDb({
        schemaVersion: 3,
        matches: [],
        teams: [],
        tournaments: [],
        grounds: [],
        matchEvents: [],
      } as any),
    ).rejects.toThrow(/signature|app/i);
  });

  it('drops identity-only matches and events the file path would drop', async () => {
    const summary = await GoogleDriveService.restoreToIndexedDb({
      app: 'Cric Scorer Pro',
      schemaVersion: 3,
      matches: [
        { id: 'm_partial' }, // no team names — file path drops
        { id: 'm_ok', teamA: 'A', teamB: 'B', totalOvers: 20, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
      ],
      teams: [],
      tournaments: [],
      grounds: [],
      matchEvents: [
        { eventId: 'ev_bad', matchId: 'm_ok' }, // no type/payload/version
        { eventId: 'ev_ok', matchId: 'm_ok', type: 'MATCH_CREATED', payload: {}, version: 1, timestamp: 1 },
      ],
    } as any);
    expect(summary.matchesCount).toBe(1);
    expect(summary.matchEventsCount).toBe(1);
    expect(await db.matches.get('m_partial')).toBeUndefined();
    expect(await db.match_events.get('ev_bad')).toBeUndefined();
  });
});
