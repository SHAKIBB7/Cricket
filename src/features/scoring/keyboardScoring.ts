/**
 * Wave U2 (audit #19): keyboard scoring for the score page —
 * the pure key→action mapper and the guard predicate behind the
 * page's window keydown listener.
 *
 * Every action maps to the SAME handler the corresponding pad
 * button calls (handleScoreRun / the modifier toggle / handleUndo
 * / handleSwapStrike) — there is deliberately no parallel scoring
 * implementation here; this module only decides WHICH handler a
 * key press means and WHETHER the press may act at all.
 *
 * Final map (from the pad's actual buttons):
 *   0 1 2 3 4 6  → runs (the keypad buttons; 5 is intentionally
 *                  unbound — 5 runs go through the pad's flow)
 *   D            → dot ball, i.e. runs = 0 (the "0 Dot" button)
 *   W            → Wicket modifier (the pad's Wicket button:
 *                  arms the flag; the next run key opens the
 *                  wicket flow, exactly like tapping)
 *   Y            → Wide modifier (the pad's Wide button)
 *   N            → No Ball modifier (the pad's No Ball button)
 *   U, Backspace → Undo (the pad's Undo button)
 *   S            → Swap strike (the pad's Swap button)
 * Escape is handled by the page itself (it closes dialogs) and is
 * not part of this map.
 */

export type ScoringKeyAction =
  | { type: 'runs'; runs: number }
  | { type: 'toggleExtra'; flag: 'wicket' | 'wide' | 'no_ball' }
  | { type: 'undo' }
  | { type: 'swapStrike' };

const RUN_KEYS: Record<string, number> = {
  '0': 0,
  '1': 1,
  '2': 2,
  '3': 3,
  '4': 4,
  '6': 6,
};

/** Maps a KeyboardEvent.key to a scoring action, or null. */
export function mapScoringKey(rawKey: string): ScoringKeyAction | null {
  if (rawKey === 'Backspace') return { type: 'undo' };
  if (rawKey.length !== 1) return null;
  const key = rawKey.toLowerCase();
  if (key in RUN_KEYS) return { type: 'runs', runs: RUN_KEYS[key] };
  switch (key) {
    case 'd':
      return { type: 'runs', runs: 0 };
    case 'w':
      return { type: 'toggleExtra', flag: 'wicket' };
    case 'y':
      return { type: 'toggleExtra', flag: 'wide' };
    case 'n':
      return { type: 'toggleExtra', flag: 'no_ball' };
    case 'u':
      return { type: 'undo' };
    case 's':
      return { type: 'swapStrike' };
    default:
      return null;
  }
}

export interface ScoringKeyContext {
  /** Tag name of the event target (INPUT/SELECT/TEXTAREA block). */
  targetTagName?: string | null;
  /** True when the event target is a contentEditable element. */
  isContentEditable?: boolean;
  /** True when any modal/dialog (or a page-replacing view) is open. */
  modalOpen: boolean;
  /** True when a modifier (Ctrl/Cmd/Alt) is held — never hijack
   *  browser/OS shortcuts. */
  hasModifier?: boolean;
  /** True when the pad is disabled because another scorer holds
   *  the claim (the handlers refuse too; this is the first gate). */
  scoringLocked: boolean;
  /** True once the match engine has loaded. */
  hasEngine: boolean;
  /** True when the innings is over (pad buttons disabled). */
  inningsOver: boolean;
  /** True when the current over is complete (pad buttons disabled). */
  overComplete: boolean;
}

/**
 * Whether a scoring key press may act. Mirrors the pad buttons'
 * own disabled state (over complete / innings over / scoring
 * locked) plus the focus and dialog guards.
 */
export function shouldHandleScoringKey(ctx: ScoringKeyContext): boolean {
  if (ctx.hasModifier) return false;
  if (
    ctx.targetTagName &&
    ['INPUT', 'SELECT', 'TEXTAREA'].includes(ctx.targetTagName)
  ) {
    return false;
  }
  if (ctx.isContentEditable) return false;
  if (ctx.modalOpen) return false;
  if (ctx.scoringLocked) return false;
  if (!ctx.hasEngine) return false;
  if (ctx.inningsOver || ctx.overComplete) return false;
  return true;
}
