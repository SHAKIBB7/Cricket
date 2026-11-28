/**
 * Bug Hunt 3 (2026-11-28) — DATA & SYNC fixes, part 3:
 * GroundRepository write paths.
 *
 *  - D3-6: saveGround's venue rename for linked matches must go
 *    through MatchRepository's queued path (match marked PENDING
 *    + UPSERT_MATCH queued) — the old raw db.matches.put never
 *    synced the rename and could clobber a concurrent scoring
 *    write with a stale snapshot.
 *  - D3-7: read-path healing (sanitizeGroundRecord via getGround)
 *    must NOT write to Dexie at all — the old fire-and-forget put
 *    bypassed the outbox and diverged local/cloud permanently.
 *    Persisting a heal is healAllExistingGrounds' job, and it
 *    must go through the queued path (PENDING + UPSERT_GROUND).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { db } from '../infrastructure/database/dexie-db';
import { GroundRepository } from '../infrastructure/storage/GroundRepository';

const T_OLD = '2024-01-01T00:00:00.000Z';

beforeEach(async () => {
  await db.grounds.clear();
  await db.matches.clear();
  await db.sync_queue.clear();
  await db.app_metadata.clear();
});

describe('D3-6 — saveGround routes linked-match venue updates through the queued path', () => {
  it('a ground rename marks linked matches PENDING and queues UPSERT_MATCH', async () => {
    const ground = await GroundRepository.saveGround({
      name: 'Old Venue Name',
      latitude: 23.81,
      longitude: 90.41,
    });

    await db.matches.put({
      id: 'm-linked',
      teamA: 'Alpha',
      teamB: 'Beta',
      status: 'COMPLETED',
      venue: 'Old Venue Name',
      groundId: ground.id,
      createdAt: T_OLD,
      updatedAt: T_OLD,
      syncStatus: 'SYNCED',
    } as any);

    // Isolate the rename's queue effects.
    await db.sync_queue.clear();

    const renamed = await GroundRepository.saveGround({
      id: ground.id,
      name: 'New Venue Name',
      latitude: 23.81,
      longitude: 90.41,
      namingSource: 'MANUAL',
      isUserConfirmed: true,
    });
    expect(renamed.name).toBe('New Venue Name');

    const match = await db.matches.get('m-linked');
    expect(match?.venue).toBe('New Venue Name');
    // The rename must be queued for sync — the old raw put left
    // the match SYNCED with no op, so the cloud kept the old
    // venue name forever.
    expect(match?.syncStatus).toBe('PENDING');
    const matchOps = await db.sync_queue
      .where('operationType')
      .equals('UPSERT_MATCH')
      .and((op) => op.entityId === 'm-linked')
      .toArray();
    expect(matchOps.length).toBe(1);
  });
});

describe('D3-7 — read-path healing never writes; explicit heal goes through the outbox', () => {
  async function seedLegacyGround() {
    await db.grounds.put({
      id: 'g-legacy',
      name: '24.0036, 90.6839',
      latitude: 24.0036,
      longitude: 90.6839,
      createdAt: T_OLD,
      updatedAt: T_OLD,
      syncStatus: 'SYNCED',
    } as any);
  }

  it('getGround returns a healed display copy but leaves the stored record untouched', async () => {
    await seedLegacyGround();

    const shown = await GroundRepository.getGround('g-legacy');
    expect(shown?.name).toBe('Unnamed Ground');

    // Give any fire-and-forget write a chance to land.
    await new Promise((r) => setTimeout(r, 25));

    const stored = await db.grounds.get('g-legacy');
    expect(stored?.name).toBe('24.0036, 90.6839');
    expect(stored?.updatedAt).toBe(T_OLD);
    expect(stored?.syncStatus).toBe('SYNCED');
    expect(await db.sync_queue.count()).toBe(0);
  });

  it('healAllExistingGrounds persists the heal as PENDING with an UPSERT_GROUND queued', async () => {
    await seedLegacyGround();

    const summary = await GroundRepository.healAllExistingGrounds();
    expect(summary.groundsHealed).toBe(1);

    const stored = await db.grounds.get('g-legacy');
    expect(stored?.name).toBe('Unnamed Ground');
    expect(stored?.syncStatus).toBe('PENDING');
    const ops = await db.sync_queue
      .where('operationType')
      .equals('UPSERT_GROUND')
      .and((op) => op.entityId === 'g-legacy')
      .toArray();
    expect(ops.length).toBe(1);
  });
});
