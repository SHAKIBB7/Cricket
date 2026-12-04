import { InningsData, Player } from './types';
import { cleanPlayerName } from './formatters';
import type { TeamPlayer } from '../teams/playerIdentity';

/**
 * Batting-card classification — the single source of truth for
 * "who has batted" and "who did not bat".
 *
 * Previously this was re-derived independently (and incorrectly) in at
 * least four places (IntegratedScoreboard, match center, both PDF
 * generators) with a `runs>0 || balls>0 || isDismissed` predicate that:
 *  - classified openers who had faced only wides as "yet to bat"
 *    (wides increment neither their balls nor the legal-ball count),
 *  - could never list real squad members, because innings player slots
 *    for positions 3-11 start with empty names — a player only appears
 *    in `players[]` once they actually come in to bat,
 *  - was suppressed entirely on completed matches in the scoreboard.
 *
 * Rules used here (cricket-correct):
 *  - A player has batted if they are dismissed, OR they are currently at
 *    the crease (striker / non-striker), OR they have a batting record
 *    (runs/balls) — the last clause covers historical/imported data whose
 *    crease indices may be stale.
 *  - Did-not-bat = named squad players who have not batted, taken from
 *    the innings player list PLUS any squad names that never received a
 *    player slot, in squad/batting order.
 */

function isRealName(name: string | null | undefined): boolean {
  if (!name) return false;
  const cleaned = cleanPlayerName(name).trim();
  return cleaned !== '' && cleaned !== 'Select Player';
}

/**
 * A batter who retired hurt: he left the crease but is NOT out
 * (engine records dismissalType without isDismissed). Any other
 * departed batter is a dismissal. Single source for the distinction
 * every card/scoreboard surface needs (Ultimate audit F1).
 */
export function isRetiredHurt(player: Player): boolean {
  return (
    !player.isDismissed &&
    (player.dismissalType === 'Retire Hurt' || player.dismissalType === 'Retired Hurt')
  );
}

export function playerHasBatted(player: Player, index: number, inn: InningsData): boolean {
  if (player.isDismissed) return true;
  // A recorded departure (wicket or retirement) means he was at the
  // crease — covers a 0-ball retired-hurt batter, who has neither
  // runs nor balls but must not be listed as did-not-bat.
  if (player.dismissalType) return true;
  if (index === inn.strikerIdx || index === inn.nonStrikerIdx) {
    // At the crease counts as batting even with 0 runs off 0 legal balls
    // (e.g. an opener who has so far faced only wides).
    return isRealName(player.name);
  }
  return (player.runs ?? 0) > 0 || (player.balls ?? 0) > 0;
}

export function getBattedPlayers(inn: InningsData): Player[] {
  return inn.players.filter((p, i) => playerHasBatted(p, i, inn) && isRealName(p.name));
}

/**
 * Players who have not batted. Returns Player entries (synthesised for
 * squad members who never got an innings slot) so existing scoreboard /
 * PDF rendering code can treat every entry uniformly.
 *
 * Phase 1 (Player ID): the dedupe keys are dual — a record or squad
 * entry carrying a stable id keys by `id:<stableId>`, everything else
 * by cleaned name, exactly as before. Player records contribute BOTH
 * their id key and their name key to the batted/all sets, so a
 * name-only squad entry for a batted player is still suppressed,
 * while an id-carrying squad entry is judged on its own identity —
 * a same-named squad member who has NOT batted is no longer hidden
 * just because his namesake did. The squad list may carry plain
 * names (legacy callers) or TeamPlayer entries (which carry ids).
 */
export function getDidNotBatPlayers(
  inn: InningsData,
  squad?: ReadonlyArray<string | TeamPlayer>,
): Player[] {
  const result: Player[] = [];
  const seen = new Set<string>();
  const nameKeyOf = (name: string) => cleanPlayerName(name).toLowerCase();
  const idKeyOf = (playerId?: string) => (playerId ? `id:${playerId}` : null);
  // The key a record/entry is judged by: its stable id when it
  // carries one, else its cleaned name (the pre-Phase-1 behaviour).
  const judgeKeyOf = (playerId: string | undefined, name: string) =>
    idKeyOf(playerId) ?? nameKeyOf(name);

  inn.players.forEach((p, i) => {
    if (!isRealName(p.name)) return;
    if (playerHasBatted(p, i, inn)) return;
    const key = judgeKeyOf(p.playerId, p.name);
    if (seen.has(key)) return;
    seen.add(key);
    result.push(p);
  });

  // Squad members who never received a player slot in this innings.
  // Records add both key forms so name-only squad entries keep the
  // old suppression behaviour against id-carrying records.
  const battedKeys = new Set<string>();
  const allPlayerKeys = new Set<string>();
  inn.players.forEach((p, i) => {
    const nameKey = nameKeyOf(p.name);
    if (nameKey) allPlayerKeys.add(nameKey);
    const idKey = idKeyOf(p.playerId);
    if (idKey) allPlayerKeys.add(idKey);
    if (playerHasBatted(p, i, inn)) {
      if (nameKey) battedKeys.add(nameKey);
      if (idKey) battedKeys.add(idKey);
    }
  });

  for (const entry of squad ?? []) {
    const rawName = typeof entry === 'string' ? entry : entry?.name;
    const entryId = typeof entry === 'string' ? undefined : entry?.id;
    if (!isRealName(rawName)) continue;
    const key = judgeKeyOf(entryId, rawName as string);
    if (seen.has(key) || battedKeys.has(key) || allPlayerKeys.has(key)) continue;
    seen.add(key);
    const synthesised = {
      // An id-carrying entry synthesises a per-person id (two
      // same-named members get distinct entries); a name-only
      // entry keeps the historical name-derived id.
      id: entryId
        ? `squad-dnb-${entryId}`
        : `squad-dnb-${key.replace(/[^a-z0-9]/g, '_')}`,
      name: cleanPlayerName(rawName as string),
      battingHand: 'Right-hand Batsman',
      runs: 0,
      balls: 0,
      fours: 0,
      sixes: 0,
      dotBalls: 0,
      ballLog: [],
      bowlersFaced: {},
      runsVsBowler: {},
      isDismissed: false,
    } as Player;
    if (entryId) synthesised.playerId = entryId;
    result.push(synthesised);
  }

  return result;
}

/** Convenience: just the display names, e.g. for PDF scorecards. */
export function getDidNotBatNames(
  inn: InningsData,
  squad?: ReadonlyArray<string | TeamPlayer>,
): string[] {
  return getDidNotBatPlayers(inn, squad).map((p) => cleanPlayerName(p.name));
}
