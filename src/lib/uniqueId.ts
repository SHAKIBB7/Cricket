/**
 * Random identity token for newly generated record / operation
 * ids (Offline-First Phase B4 hardening).
 *
 * Prefers `crypto.randomUUID()` — the same source the player-id
 * mint (`domain/teams/playerIdentity.newPlayerId`) already
 * uses — and falls back to the historical
 * Math.random + timestamp mix on platforms without it (older
 * browsers / non-secure contexts). Callers keep their existing
 * id formats (`op_…`, `match_…`, `evt_…`, `ev_…` prefixes and
 * timestamp segments); only the entropy segment changes.
 * Existing stored ids are never rewritten — ids are opaque
 * everywhere they are consumed.
 */
export function randomIdToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  }
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}
