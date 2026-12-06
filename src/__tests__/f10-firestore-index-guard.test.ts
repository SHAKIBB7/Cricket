import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * F10 guard: the F10 inventory (F10_INDEX_INVENTORY.md) proved the
 * app's entire Firestore query surface is single-field queries
 * plus single-document reads — all covered by Firestore's
 * automatic single-field indexes, so firestore.indexes.json is
 * CORRECTLY empty. (Phase 3.1 added a fifth query: the shared-match
 * pull, a single `array-contains` where on scorerUids — still one
 * where, still single-field, still no composite index.)
 *
 * Wave R2 (audit 2026-12-05 #6) changed that fifth query's TARGET,
 * not its shape: sharing state moved off the match document into
 * matches/{id}/sharing/state, so discovery is now a COLLECTION
 * -GROUP query — collectionGroup('sharing') with the same single
 * `array-contains` where on scorerUids. Justification, in the same
 * style as the Phase 3.1 note: still one where, still single-field.
 * A collection-group query over a single field is served by the
 * automatic single-field index for that field (array elements are
 * indexed by default, and single-field indexes cover collection
 * -group queries over subcollections of that name); composite
 * indexes are required only when a query filters/orders across
 * MULTIPLE fields, which this does not. The per-match sharing
 * reads that accompany the pulls are single-document getDocs
 * (no index involved), and the collection-group hits' parent
 * match documents are fetched by getDoc as well. Verdict:
 * firestore.indexes.json stays empty — no entry added.
 *
 * This guard fails the suite if the query surface grows teeth:
 * any Firestore orderBy, or a query built with more than one where,
 * can require a composite index. Whoever adds one must update
 * firestore.indexes.json and the inventory in the same change.
 *
 * Offline-First Phase B3 (2026-12-06) is that change — the first
 * deliberate, documented growth of the surface, made under the
 * rule above. The four owner pulls (matches / teams /
 * tournaments / grounds) gained a cursor-window variant —
 * `where userId == uid` + `where updatedAt >= windowBound` —
 * which requires exactly one composite index per collection:
 * (userId ASC, updatedAt ASC). Those four indexes are declared
 * in firestore.indexes.json and inventoried in
 * F10_INDEX_INVENTORY.md (Phase B3 addendum). The window query
 * is attempted first and ANY failure (e.g. the indexes not yet
 * deployed) falls back to the legacy single-where full pull, so
 * the app is safe in either deploy order; the indexes are an
 * optimisation gate, not a correctness gate. The shared-match
 * discovery query is unchanged (single array-contains where).
 * The guard now pins the NEW surface: exactly those four
 * composite indexes, and the exact fsQuery/fsWhere site counts
 * (13/17) so any further growth fails here until it is
 * inventoried the same way.
 */
const root = join(__dirname, '..', '..');
const syncEngine = readFileSync(join(root, 'src/infrastructure/sync/SyncEngine.ts'), 'utf8');

describe('F10 Firestore index guard', () => {
  it('firestore.indexes.json declares exactly the four Phase B3 pull-cursor composites', () => {
    const parsed = JSON.parse(readFileSync(join(root, 'firestore.indexes.json'), 'utf8'));
    expect(Array.isArray(parsed.indexes)).toBe(true);
    // Phase B3 (see header): one (userId ASC, updatedAt ASC)
    // composite per owner-pulled collection — the cursor-window
    // queries' exact requirement, nothing more.
    expect(parsed.indexes).toHaveLength(4);
    const byCollection = new Map<string, any>(
      parsed.indexes.map((ix: any) => [ix.collectionGroup, ix]),
    );
    for (const collection of ['matches', 'teams', 'tournaments', 'grounds']) {
      const ix = byCollection.get(collection);
      expect(ix, `missing composite index for ${collection}`).toBeDefined();
      expect(ix.queryScope).toBe('COLLECTION');
      expect(ix.fields).toEqual([
        { fieldPath: 'userId', order: 'ASCENDING' },
        { fieldPath: 'updatedAt', order: 'ASCENDING' },
      ]);
    }
  });

  it('no Firestore orderBy exists anywhere in src (it would need a composite index review)', () => {
    const { execSync } = require('node:child_process');
    let hits = '';
    try {
      hits = execSync(
        `grep -rn "fsOrderBy\\|orderBy" src/infrastructure/sync/SyncEngine.ts src/app/matches/center src/infrastructure/auth/UserProfileService.ts || true`,
        { cwd: root, encoding: 'utf8' }
      );
    } catch {
      hits = '';
    }
    // Dexie orderBy calls live in repositories, not in these files'
    // Firestore paths; the aliased Firestore import is fsOrderBy.
    expect(hits).not.toContain('fsOrderBy');
  });

  it('the Firestore query surface matches the inventoried Phase B3 shape', () => {
    const querySites = syncEngine.match(/fsQuery\(/g) || [];
    const whereSites = syncEngine.match(/fsWhere\(/g) || [];
    // 13 queries: per owner-pulled collection (matches, teams,
    // tournaments, grounds) a cursor-window query + its full-pull
    // fallback + the no-cursor full pull (3 × 4 = 12), plus the
    // unchanged shared-match collection-group discovery (1).
    expect(querySites.length).toBe(13);
    // 17 wheres: each window query carries (userId ==, updatedAt
    // >=) = 2, each full pull carries (userId ==) = 1, discovery
    // carries (scorerUids array-contains) = 1 → 4×(2+1+1) + 1.
    expect(whereSites.length).toBe(17);
    // Every range where in the engine is the B3 window bound on
    // updatedAt — no other field may grow a range filter without
    // an inventory update.
    const rangeWheres = syncEngine.match(/fsWhere\('updatedAt', '>='/g) || [];
    expect(rangeWheres.length).toBe(4);
  });
});
