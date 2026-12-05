/**
 * Theme preference resolution (Colour programme, 2026-12-05).
 *
 * The app ships exactly two themes and DARK is the flagship: a user
 * with no stored preference opens the app dark, regardless of the
 * OS colour-scheme preference (CREX-style dark-first). A stored
 * preference always wins over that default.
 *
 * Resolution:
 *  - stored 'dark'            -> dark
 *  - stored 'light'           -> light
 *  - nothing stored           -> dark (flagship default)
 *  - any other stored value   -> light. This is the migration path
 *    for a stored value naming a theme the app no longer ships:
 *    it was an explicit user choice, so it must not be overridden
 *    by the flagship default — it lands on light.
 *
 * The anti-FOUC init script in src/app/layout.tsx mirrors this
 * exact logic inline (it runs before any module can load); the
 * full resolution matrix is pinned for both implementations by
 * the theme test suites under src/__tests__.
 */
export type ResolvedTheme = 'light' | 'dark';

export function resolveThemePreference(stored: string | null | undefined): ResolvedTheme {
  if (stored === 'dark' || stored === null || stored === undefined) {
    return 'dark';
  }
  return 'light';
}
