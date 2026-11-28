/**
 * Platform & capability detection (PWA programme, Phase 2 design D1).
 *
 * One shared source of truth for "where is the app running and what
 * can this browser do", consumed by the install system and any
 * platform-aware UI. Feature detection is preferred wherever a
 * capability API exists; the user agent is only used for the
 * form-factor fork (there is no capability API for "is this iOS",
 * and the install instructions genuinely differ per platform).
 *
 * The pure functions take their inputs explicitly so they can be
 * unit-tested without a DOM.
 */

export type FormFactor = 'android' | 'ios' | 'ipados' | 'windows' | 'macos' | 'other';

export type DisplayMode = 'standalone' | 'browser';

export interface PlatformInfo {
  formFactor: FormFactor;
  displayMode: DisplayMode;
  /** True when running as an installed app (standalone display). */
  isStandalone: boolean;
  capabilities: {
    serviceWorker: boolean;
    /** navigator.storage.persist is callable (grant still varies). */
    storagePersist: boolean;
    /** Background Sync API presence — diagnostics only, never relied on (iOS lacks it). */
    backgroundSync: boolean;
    /** An install prompt event can exist here (Chromium family). */
    installPromptEvent: boolean;
  };
}

/**
 * Form factor from UA signals. iPadOS 13+ reports a Macintosh UA;
 * the standard discriminator is touch points on a "Mac" UA.
 */
export function detectFormFactor(userAgent: string, maxTouchPoints: number): FormFactor {
  const ua = userAgent || '';
  if (/iPad/i.test(ua)) return 'ipados';
  if (/iPhone|iPod/i.test(ua)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  if (/Windows/i.test(ua)) return 'windows';
  if (/Macintosh|Mac OS X/i.test(ua)) {
    return maxTouchPoints > 1 ? 'ipados' : 'macos';
  }
  return 'other';
}

/** iOS-family devices never fire beforeinstallprompt. */
export function isAppleFormFactor(f: FormFactor): boolean {
  return f === 'ios' || f === 'ipados';
}

export interface WebViewGlobalsLike {
  /** Capacitor's injected bridge global. */
  Capacitor?: unknown;
  /** Cordova/PhoneGap's injected bridge global. */
  cordova?: unknown;
}

/** The slice of the Capacitor global this module relies on. */
export interface CapacitorGlobalLike {
  /** Capacitor's own platform check: the native bridge injects `() => true`; the web runtime's default returns false. */
  isNativePlatform?: () => boolean;
}

/**
 * True when the app is running inside an embedded WebView — an
 * Android System WebView hosted by a native wrapper (Capacitor /
 * Cordova), as opposed to a full browser (Chrome, Safari, or a
 * TWA, which IS Chrome and therefore unaffected).
 *
 * Why it matters (bug hunt P-1/P-2/P-11): Google rejects OAuth
 * from embedded WebViews, blob downloads have no handler there,
 * and `beforeinstallprompt` never fires — so sign-in, file
 * delivery and the install surface all need wrapper-aware paths.
 *
 * Signals, strongest first:
 *  - a native bridge global (Capacitor / Cordova inject one);
 *  - '; wv)' in the UA — the marker Android appends for WebView;
 *  - a bare 'WebView' token (some OEM wrappers);
 *  - iOS: an AppleWebKit UA with NO 'Safari' token — WKWebView
 *    omits it, Mobile Safari always includes it.
 *
 * Pure and injectable for unit tests, like the rest of this file.
 */
export function isEmbeddedWebView(
  userAgent?: string,
  globals: WebViewGlobalsLike = typeof window !== 'undefined' ? (window as unknown as WebViewGlobalsLike) : {},
): boolean {
  if (globals.Capacitor !== undefined || globals.cordova !== undefined) {
    return true;
  }
  const ua = userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  if (!ua) return false;
  if (/;\s*wv\)/i.test(ua) || /WebView/i.test(ua)) return true;
  if (/iPhone|iPad|iPod/i.test(ua) && /AppleWebKit/i.test(ua) && !/Safari/i.test(ua)) return true;
  return false;
}

/**
 * True when running inside THIS app's native wrapper — the
 * Capacitor shell — as opposed to a real browser tab, an installed
 * PWA, or a GENERIC embedded WebView (a Gmail / Facebook in-app
 * browser, a third-party Cordova app, …). This is the gate for
 * native-only capabilities such as the native Google sign-in
 * bridge (src/infrastructure/auth/nativeGoogleSignIn.ts).
 *
 * Bug hunt 3, P3-3: this used to be an exact alias of
 * isEmbeddedWebView(), which made the "embedded WebView without
 * the native bridge → redirect sign-in" fallback in
 * FirebaseAuthService unreachable — every embedded WebView was
 * sent down the native path, where the plugin's WEB implementation
 * runs a popup Google blocks (disallowed_useragent). The two
 * predicates are now deliberately different:
 *  - isEmbeddedWebView() answers "is this any embedded WebView"
 *    (UA heuristics included) — used for wrapper-aware UI/SW
 *    behaviour and PlatformContext's `isNativeWrapper` field;
 *  - isNativeWrapper() answers "is this the Capacitor native
 *    runtime", using Capacitor's own detection: the native bridge
 *    injects window.Capacitor with isNativePlatform() === true,
 *    while the web runtime's global reports false and generic
 *    WebViews have no Capacitor global at all. UA signals alone
 *    NEVER make this true.
 *
 * A bare Capacitor global without isNativePlatform() is treated
 * as native: the web runtime always provides that function, so a
 * global lacking it can only have come from a native bridge
 * injection.
 *
 * Hydration safety: like the rest of this module this is a pure
 * function of its inputs; callers invoke it from handlers/effects
 * only, never during first render.
 */
export function isNativeWrapper(
  userAgent?: string,
  globals: WebViewGlobalsLike = typeof window !== 'undefined' ? (window as unknown as WebViewGlobalsLike) : {},
): boolean {
  void userAgent; // UA heuristics are isEmbeddedWebView()'s job; native means the Capacitor runtime.
  const cap = globals.Capacitor as CapacitorGlobalLike | undefined;
  if (cap === undefined || cap === null) return false;
  if (typeof cap.isNativePlatform === 'function') {
    try {
      return cap.isNativePlatform() === true;
    } catch {
      return false;
    }
  }
  return true;
}

export interface NavigatorLike {
  userAgent: string;
  maxTouchPoints?: number;
  standalone?: boolean;
  serviceWorker?: unknown;
  storage?: { persist?: unknown };
  userAgentData?: { platform?: string };
}

/** Reads the live browser environment. Safe to call during SSR (returns browser/other defaults). */
/** The platform SSR renders with — also the client's first-render value (hydration). */
export const SERVER_PLATFORM: PlatformInfo = {
  formFactor: 'other',
  displayMode: 'browser',
  isStandalone: false,
  capabilities: { serviceWorker: false, storagePersist: false, backgroundSync: false, installPromptEvent: false },
};

export function detectPlatform(): PlatformInfo {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return SERVER_PLATFORM;
  }

  const nav = navigator as NavigatorLike;
  const formFactor = detectFormFactor(nav.userAgent, nav.maxTouchPoints ?? 0);

  const standaloneMq = typeof window.matchMedia === 'function'
    && window.matchMedia('(display-mode: standalone)').matches;
  const iosStandalone = nav.standalone === true;
  const isStandalone = standaloneMq || iosStandalone;

  return {
    formFactor,
    displayMode: isStandalone ? 'standalone' : 'browser',
    isStandalone,
    capabilities: {
      serviceWorker: 'serviceWorker' in navigator,
      storagePersist: typeof nav.storage?.persist === 'function',
      backgroundSync: 'serviceWorker' in navigator && 'SyncManager' in window,
      installPromptEvent: !isAppleFormFactor(formFactor),
    },
  };
}
