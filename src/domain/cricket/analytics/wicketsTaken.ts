import { cleanPlayerName, playerNameKey } from '../formatters';
import type { FallOfWicket } from '../types';

/**
 * The wickets a bowler actually took, from a fall-of-wickets list.
 *
 * One matcher for every surface (bowler profile section, profile
 * share card) — audit 2026-11-10 found the modal and the card
 * filtering differently, and the modal's dismissal-substring rule
 * crediting fielders and run-outs. Channels, in order:
 *
 * 1. Stable identity: `bowlerId === bowler.id` (F9-stamped data).
 * 2. The engine-stamped `bowler` name on the FoW entry.
 * 3. Legacy dismissal-text-only records: the bowled-by slot of the
 *    dismissal string ("... b Naeem", "c & b Naeem", a bare
 *    "b Naeem"). A name appearing anywhere else in the text — a
 *    catcher ("c Naeem b Rakibul") or a run-out actor
 *    ("run out (Naeem)") — does NOT credit the bowler.
 */
export function wicketsTakenByBowler(
  fallOfWickets: FallOfWicket[] | undefined,
  bowler: { id?: string; name: string }
): FallOfWicket[] {
  const name = cleanPlayerName(bowler.name || '');
  if (!name) return [];
  const key = playerNameKey(name);
  return (fallOfWickets || []).filter((w) => {
    if (!w) return false;
    if (w.bowlerId && bowler.id && w.bowlerId === bowler.id) return true;
    if (w.bowler && playerNameKey(w.bowler) === key) return true;
    if (w.dismissal) {
      // Bug Hunt 7 (2026-12-08): the old substring test credited a
      // prefix-named bowler with another bowler's wickets ("Hasan"
      // matched "c Z b Hasan Ali"). Parse the bowler segment after
      // the " b " marker and compare it as a whole name through
      // the canonical key instead.
      const d = w.dismissal.toLowerCase();
      const marker = d.indexOf(' b ');
      const bowlerPart =
        marker >= 0 ? d.slice(marker + 3) : d.startsWith('b ') ? d.slice(2) : null;
      if (bowlerPart && playerNameKey(bowlerPart) === key) return true;
    }
    return false;
  });
}

/**
 * Penalty entries (`+5P` / `-5P`) live in over logs but are team
 * penalties, not deliveries — surfaces that draw ball circles or
 * total an over must exclude them (the engine's maiden accounting
 * skips them for the same reason).
 */
export function isPenaltyToken(token: string): boolean {
  return /^[+-]\d+P$/.test(token.trim());
}
