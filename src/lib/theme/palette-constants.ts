/**
 * Palette constants (adoption pass, 2026-12-05).
 *
 * The single home for colour literals that JS/SVG contexts need as
 * VALUES (SVG fill/stroke attributes, lottie accent props, canvas/JS
 * colour picks). Class strings and inline styles use the CSS tokens
 * in globals.css / tailwind.config instead — these constants MIRROR
 * token values where a token exists (noted per entry) so a rendered
 * colour never depends on which mechanism a surface uses.
 *
 * Anything colour-like in a component that is not a token class, a
 * var(--…) reference, or an import from this module is a regression —
 * src/__tests__/token-adoption.test.ts enforces that.
 */

/** Mirror of the --brand-* scale in globals.css (SVG/JS contexts). */
export const BRAND_HEX = {
  50: '#ecfdf5',
  100: '#d1fae5',
  200: '#a7f3d0',
  300: '#6ee7b7',
  400: '#34d399',
  500: '#10b981',
  600: '#059669',
  700: '#1b7a4e',
  800: '#047857',
  900: '#065f46',
  925: '#0b3d2e',
  950: '#022c22',
} as const;

/** Mirror of the --tourney-* fixed palette in globals.css. */
export const TOURNEY_HEX = {
  navy: '#181868',
  navyDeep: '#101048',
  gold: '#e8b850',
} as const;

/** Mirror of the --live-* fixed broadcast palette in globals.css. */
export const LIVE_HEX = {
  sage: '#9db8a9',
  mist: '#e8eef3',
  sageSoft: '#c4dccd',
  fog: '#c7d2dc',
  sagePale: '#bcd4c6',
  pine: '#1c4d38',
  abyss: '#0a2e21',
  wicket: '#dc2626',
  amber: '#f59e0b',
} as const;

/** Broadcast scoreboard accents (mirror --broadcast-* in globals.css). */
export const BROADCAST_GREEN = '#34c759';
export const BROADCAST_RED = '#ff3b30';

/** Away-team plane accent (lottie default, team badge fallback). */
export const PLANE_ACCENT = '#3B82F6';

/** Google identity colours — the official "G" mark palette. */
export const GOOGLE_BRAND = {
  blue: '#4285F4',
  green: '#34A853',
  yellow: '#FBBC05',
  red: '#EA4335',
} as const;

/** Win%-worm / live chart series (live page): two brand steps, the
 *  live amber, and one chart blue with no token equivalent. */
export const LIVE_CHART_COLORS = [
  BRAND_HEX[700],
  BRAND_HEX[600],
  LIVE_HEX.amber,
  '#3B82F6',
] as const;

/** Pitch illustration palette shared by the wagon wheel and the
 *  shot-zone picker (drawn grass/strip artwork, not UI chrome). */
export const PITCH_COLORS = {
  grassPale: '#B9EBCB',
  grass: '#7ED492',
  grassDeep: '#4CAF72',
  grassLine: '#2F9E63',
  strip: '#E9DBA6',
  stripLine: '#C9B578',
  deep: '#064E33',
  label: '#14532D',
  labelSelected: '#B45309',
  white: '#FFFFFF',
} as const;

/** Wagon Wheel zone picker — the fixed LIGHT "Enterprise Light"
 *  palette TAIMUR picked from the enterprise mockups (2026-12-07).
 *  Theme-independent by design (like the Summary page's Broadcast
 *  Dark hero): the popup is a white enterprise card over the
 *  dimmed scoreboard in both app themes. */
export const WAGON_PICKER_LIGHT = {
  card: '#FFFFFF',
  ink: '#0F241A',
  sub: '#64748B',
  border: '#E2E8F0',
  tile: '#F1F5F9',
  tileLabel: '#475569',
  skipBg: '#F8FAFC',
  skipBorder: '#CBD5E1',
  field: '#57B06E',
  scrim: 'rgba(6,24,16,0.44)',
  shadow: '0 18px 44px rgba(2,32,20,0.35)',
  // TAIMUR's template wagon wheel (2026-12-08): pale-blue sectors
  // in two tones, white dividers, the zone names inside the
  // sectors and OFF-SIDE / LEG-SIDE markers on the horizontal.
  sectorPale: '#E4F1F8',
  sectorDeep: '#BEE0F0',
  sectorLine: '#FFFFFF',
  nameInk: '#34424E',
} as const;

/** Hold-to-confirm ring tones (HoldResultButton progress ring). */
export const HOLD_RING_COLORS = {
  red: '#f87171',
  amber: '#f59e0b',
  amberDeep: '#d97706',
  go: BRAND_HEX[500],
} as const;

/** Navigation icon artwork palette (CricketNavIcons glyph fills —
 *  drawn artwork; brand steps reference BRAND_HEX values). */
export const NAV_ICON_COLORS = {
  white: '#ffffff',
  slate50: '#f8fafc',
  slate300: '#cbd5e1',
  slate400: '#94a3b8',
  slate500: '#64748b',
  slate600: '#475569',
  slate700: '#334155',
  slate800: '#1e293b',
  brand200: BRAND_HEX[200],
  brand400: BRAND_HEX[400],
  brand500: BRAND_HEX[500],
  brand600: BRAND_HEX[600],
  brand800: BRAND_HEX[800],
  red400: '#f87171',
  red600: '#dc2626',
  dangerDeep: '#b91c1c',
  yellow200: '#fef08a',
  yellow300: '#fde047',
  yellow600: '#ca8a04',
  yellow700: '#a16207',
  yellow800: '#854d0e',
  gold: '#eab308',
} as const;

/** Map marker (CricketMarkerIcon divIcon SVG string). */
export const MAP_MARKER_COLORS = {
  pin: BRAND_HEX[600],
  alert: LIVE_HEX.wicket,
  danger: '#b91c1c',
  dangerSoft: '#fecaca',
  fg: '#ffffff',
  shadow: '#000',
} as const;

/** Framer-motion hover tints with no token equivalent (the brand
 *  one is written rgb(var(--brand-500-rgb) / 0.15) at the call site). */
export const HOVER_TINTS = {
  blue: 'rgba(59, 130, 246, 0.15)',
  grey: 'rgba(156, 163, 175, 0.15)',
} as const;

/** Chess-mode button rainbow ring (conic gradient string; the
 *  emerald stop is the brand-500 token, the rest are one-off hues). */
export const CHESS_CONIC_GRADIENT =
  'conic-gradient(from 0deg, #06b6d4 0%, #3b82f6 18%, #8b5cf6 36%, #ec4899 54%, var(--brand-500) 74%, #06b6d4 100%)';

/** Small UI blues/violets used as SVG fills in the tools panel. */
export const UI_ICON_HEX = {
  blue600: '#2563eb',
  blue700: '#1d4ed8',
  violet600: '#7c3aed',
  amber600: '#d97706',
} as const;

/** Keypad press-celebration glow colours (TAIMUR, 2026-12-06) — one
 *  per run tier; alpha grows with the run value. Consumed by
 *  components/scoring/keypadCelebration.ts as the --kp-glow var. */
export const KEYPAD_GLOW = {
  dot: 'rgba(148,163,184,0.35)',
  single: 'rgba(16,185,129,0.40)',
  double: 'rgba(16,185,129,0.50)',
  three: 'rgba(5,150,105,0.55)',
  four: 'rgba(59,130,246,0.60)',
  six: 'rgba(168,85,247,0.75)',
} as const;

/** Main-score wicket digit + fall flash (TAIMUR, 2026-12-14).
 *  `base` mirrors Tailwind rose-400, the permanent wicket-count
 *  colour on the dark score heroes; `peak` is the brief flash tint. */
export const WICKET_FLASH_COLORS = {
  base: '#fb7185',
  peak: '#ffe4e6',
  shadowTransparent: 'rgba(251, 113, 133, 0)',
  shadowPeak: 'rgba(251, 113, 133, 0.85)',
} as const;
