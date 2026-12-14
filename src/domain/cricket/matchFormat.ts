/**
 * Match format name for an overs count (TAIMUR, 2026-12-14).
 *
 * Named formats get their proper name; everything else follows the
 * T{overs} convention so no overs value is ever nameless:
 *   6  -> Powerplay    (TAIMUR's name)
 *   10 -> T10          (international format)
 *   15 -> Super Ninety (TAIMUR's name — 90 balls)
 *   20 -> T20          (international format)
 *   50 -> ODI          (international format)
 *   n  -> T{n}         (5 -> T5, 12 -> T12, 7 -> T7, ...)
 *
 * `named` marks the proper-name formats so the UI can render them
 * filled while generic T{n} names render as a light tint.
 * Names are proper nouns and stay Latin in Bengali mode too
 * (digits inside T{n} stay Latin, matching the mockup).
 */
export interface MatchFormatName {
  name: string;
  named: boolean;
}

const NAMED_FORMATS: Record<number, string> = {
  6: 'Powerplay',
  10: 'T10',
  15: 'Super Ninety',
  20: 'T20',
  50: 'ODI',
};

export function formatNameForOvers(overs: number): MatchFormatName {
  const named = NAMED_FORMATS[overs];
  if (named) return { name: named, named: true };
  return { name: `T${overs}`, named: false };
}
