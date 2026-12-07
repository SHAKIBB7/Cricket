import { cleanPlayerName, playerNameKey } from '../formatters';
import type { MatchScorecard } from '../types';

/**
 * F9-β4: cross-match identity index for name-based analytics.
 *
 * Match records written since β3 carry a stable `playerId` alongside
 * the display name of the day. A player who was renamed (in the teams
 * editor, where renames keep the id) therefore appears under
 * DIFFERENT names in different matches. This index learns, from the
 * records themselves, every name variant a stable id has used —
 * letting a name-keyed surface (the analytics page's pickers) unify
 * a renamed player's history in both directions:
 *
 *   select the NEW name → old-name records with the same id match;
 *   select the OLD name → new-name records with the same id match.
 *
 * Records without a playerId keep matching by name — since the
 * 2026-12-07 name-key fix, by the canonical playerNameKey rather
 * than the exact cleaned spelling, so case/spacing variants of a
 * name match each other. Two distinct people who share a name and
 * carry different ids are NOT unified with each other (their
 * variants stay disjoint).
 */
export interface PlayerIdentityIndex {
  /** stable playerId -> every cleaned display name it has used */
  namesByStableId: Map<string, Set<string>>;
}

export function buildPlayerIdentityIndex(
  scorecards: readonly MatchScorecard[]
): PlayerIdentityIndex {
  const namesByStableId = new Map<string, Set<string>>();
  const visit = (rec: { name?: string; playerId?: string } | undefined) => {
    if (!rec?.playerId) return;
    const cleaned = cleanPlayerName(rec.name || '');
    if (!cleaned) return;
    let set = namesByStableId.get(rec.playerId);
    if (!set) {
      set = new Set<string>();
      namesByStableId.set(rec.playerId, set);
    }
    set.add(cleaned);
  };

  for (const m of scorecards || []) {
    for (const inn of [m.firstInnings, m.secondInnings]) {
      inn?.players?.forEach(visit);
      inn?.bowlers?.forEach(visit);
    }
  }
  return { namesByStableId };
}

/**
 * Does the identity index know `playerId` under a name that is the
 * same person as `name`? Comparison is by the canonical
 * playerNameKey (2026-12-07 name-key fix): a variant differing only
 * by case, spacing or Unicode form counts as the same name. The
 * stored variant sets keep their display spellings — only the
 * COMPARISON is keyed, so two DIFFERENT ids that happen to share a
 * folded name are never merged into each other (this helper is
 * always scoped to one id).
 */
export function indexHasNameVariant(
  index: PlayerIdentityIndex,
  playerId: string,
  name: string
): boolean {
  const key = playerNameKey(name || '');
  if (!key) return false;
  const variants = index.namesByStableId.get(playerId);
  if (!variants) return false;
  for (const variant of variants) {
    if (playerNameKey(variant) === key) return true;
  }
  return false;
}

/**
 * The stable id (if any) the index has seen under a name key-equal
 * to `name`. When several ids share the folded name, the first in
 * index order wins — callers use this only to ATTRIBUTE a name-only
 * record, and id-carrying records never consult it.
 */
export function findStableIdByNameVariant(
  index: PlayerIdentityIndex,
  name: string
): string | undefined {
  const key = playerNameKey(name || '');
  if (!key) return undefined;
  for (const [playerId, variants] of index.namesByStableId) {
    for (const variant of variants) {
      if (playerNameKey(variant) === key) return playerId;
    }
  }
  return undefined;
}

/**
 * Does this innings record belong to the person the user selected by
 * name? True on a canonical-key name match (legacy behaviour, now
 * case/spacing-insensitive via playerNameKey), or when the record's
 * stable id has ALSO been seen under the selected name in some
 * match (a rename variant).
 */
export function playerRecordMatchesSelection(
  index: PlayerIdentityIndex,
  record: { name?: string; playerId?: string },
  selectedName: string
): boolean {
  const selectedKey = playerNameKey(selectedName || '');
  if (!selectedKey) return false;
  if (playerNameKey(record?.name || '') === selectedKey) return true;
  if (record?.playerId) {
    return indexHasNameVariant(index, record.playerId, selectedName);
  }
  return false;
}
