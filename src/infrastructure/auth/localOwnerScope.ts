/**
 * Local owner scope (multi-user device separation, 2026-12-08).
 *
 * The on-device Dexie pool is shared by whoever uses this device,
 * but list surfaces should only show the signed-in account's own
 * records. Before this module, every list getter returned the
 * whole pool, so two accounts used on one phone saw each other's
 * matches, teams, tournaments and grounds locally (cloud data was
 * always strictly separated by Firestore rules + uid-scoped
 * pulls; this closes the local-visibility half).
 *
 * Visibility rule for a record, given the current scope uid:
 *   - no scope uid (signed out / guest / not yet known) → visible
 *     (a scorer at the ground with an expired session must never
 *     lose sight of the device's matches);
 *   - record has no userId (created as guest, not yet claimed)
 *     → visible (claimGuestRecords stamps it to whoever signs in);
 *   - record.userId === scope uid → visible;
 *   - scope uid ∈ record.scorerUids → visible (a co-scorer must
 *     keep seeing the shared match on their list).
 * Anything else belongs to a different account on this device
 * and is hidden from lists. By-id getters are NOT scoped: deep
 * links and sharing flows resolve records by id on purpose.
 *
 * The scope uid is set by AuthContext on every auth-state change.
 * Until it has run (first frames, tests, SSR-adjacent paths) the
 * resolver falls back to the persisted profile record
 * (user_profile 'current': uid + isLoggedIn), which the previous
 * session wrote — so a returning signed-in user is scoped from
 * the first list load, and a signed-out device stays unscoped.
 */
// Offline Phase 1 (2026-12-21): Dexie is loaded lazily inside
// resolveLocalOwnerUid — this module sits in the root layout graph
// (AuthContext), and a static dexie-db import put the whole Dexie
// chunk (~96 KB) in every route's initial bundle.

let explicitUid: string | null | undefined;

/** Called by AuthContext whenever the auth state resolves. */
export function setLocalOwnerUid(uid: string | null): void {
  explicitUid = uid;
}

/** Test hook: forget the explicit scope (back to profile fallback). */
export function resetLocalOwnerScope(): void {
  explicitUid = undefined;
}

export async function resolveLocalOwnerUid(): Promise<string | null> {
  if (explicitUid !== undefined) return explicitUid;
  try {
    const { db } = await import('../database/dexie-db');
    const rec = await db.user_profile.get('current');
    if (rec?.isLoggedIn && rec.uid) return rec.uid;
  } catch {
    // Database unavailable (unit tests without Dexie, hardened
    // environments): fall through to unscoped.
  }
  return null;
}

export interface OwnerScopedRecord {
  userId?: string | null;
  scorerUids?: string[] | null;
}

export function isVisibleToOwner(
  record: OwnerScopedRecord,
  uid: string | null,
): boolean {
  if (!uid) return true;
  if (!record.userId) return true;
  if (record.userId === uid) return true;
  return (
    Array.isArray(record.scorerUids) && record.scorerUids.includes(uid)
  );
}

/** Filters a list-surface result down to the current scope. */
export async function filterToLocalOwner<T extends OwnerScopedRecord>(
  rows: T[],
): Promise<T[]> {
  const uid = await resolveLocalOwnerUid();
  if (!uid) return rows;
  return rows.filter((r) => isVisibleToOwner(r, uid));
}
