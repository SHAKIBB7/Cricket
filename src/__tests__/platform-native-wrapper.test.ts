// @vitest-environment jsdom
/**
 * isNativeWrapper vs isEmbeddedWebView (bug hunt 3, P3-3).
 *
 * P3-3: isNativeWrapper() used to be an exact alias of
 * isEmbeddedWebView(), so FirebaseAuthService's "embedded WebView
 * without the native bridge → keep the P-1 redirect behaviour"
 * fallback was dead code — a generic in-app browser (Gmail /
 * Facebook WebView) was sent down the native path, where the
 * plugin's web implementation runs a Google-blocked popup.
 *
 * The fix uses Capacitor's own detection: the native bridge
 * injects window.Capacitor with isNativePlatform() === true; the
 * web runtime reports false; generic WebViews have no Capacitor
 * global at all. UA embedding signals alone never make
 * isNativeWrapper true, while isEmbeddedWebView keeps answering
 * the broader question for its existing callers.
 *
 * The integration half drives the REAL platform module (no mock)
 * through signInWithGoogleNative: generic WebView → 'not-native'
 * (so the service falls back to redirect); true Capacitor shell →
 * the native picker path is taken.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { isNativeWrapper, isEmbeddedWebView } from '../lib/platform';

const WV_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0 Mobile Safari/537.36; wv)';
const CHROME_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';

describe('isNativeWrapper (P3-3)', () => {
  it('is true in the real Capacitor shell (bridge isNativePlatform() === true)', () => {
    expect(isNativeWrapper(WV_UA, { Capacitor: { isNativePlatform: () => true } })).toBe(true);
  });

  it('is false for a generic embedded WebView with no Capacitor bridge (Gmail/Facebook in-app browser)', () => {
    expect(isEmbeddedWebView(WV_UA, {})).toBe(true); // still an embedded WebView…
    expect(isNativeWrapper(WV_UA, {})).toBe(false); // …but NOT the native wrapper
  });

  it('is false when the Capacitor web runtime is present (isNativePlatform() === false)', () => {
    expect(isNativeWrapper(CHROME_UA, { Capacitor: { isNativePlatform: () => false } })).toBe(false);
  });

  it('is false in a plain browser with no Capacitor global', () => {
    expect(isNativeWrapper(CHROME_UA, {})).toBe(false);
  });

  it('treats a bare bridge-injected Capacitor global (no isNativePlatform) as native', () => {
    expect(isNativeWrapper(WV_UA, { Capacitor: {} })).toBe(true);
  });

  it('does not mistake a Cordova global for the Capacitor wrapper', () => {
    expect(isNativeWrapper(WV_UA, { cordova: {} })).toBe(false);
  });
});

// --- Integration: real platform module through the native bridge ---

const mockPluginSignInWithGoogle = vi.fn();
const mockSignInWithCredential = vi.fn();

vi.mock('@capacitor-firebase/authentication', () => ({
  FirebaseAuthentication: {
    signInWithGoogle: (...args: any[]) => mockPluginSignInWithGoogle(...args),
  },
}));

vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: {
    credential: (idToken: string) => ({ providerId: 'google.com', _idToken: idToken }),
  },
  signInWithCredential: (...args: any[]) => mockSignInWithCredential(...args),
}));

vi.mock('../infrastructure/auth/firebase', () => ({
  auth: { __stubAuth: true },
}));

import { signInWithGoogleNative } from '../infrastructure/auth/nativeGoogleSignIn';

describe('signInWithGoogleNative with the real isNativeWrapper (P3-3)', () => {
  beforeEach(() => {
    mockPluginSignInWithGoogle.mockReset();
    mockSignInWithCredential.mockReset();
  });

  afterEach(() => {
    delete (window as any).Capacitor;
  });

  it('returns not-native in a generic WebView (no Capacitor global), plugin untouched', async () => {
    delete (window as any).Capacitor;
    const result = await signInWithGoogleNative();
    expect(result).toEqual({ status: 'not-native' });
    expect(mockPluginSignInWithGoogle).not.toHaveBeenCalled();
  });

  it('takes the native path in the true Capacitor shell', async () => {
    (window as any).Capacitor = { isNativePlatform: () => true };
    mockPluginSignInWithGoogle.mockResolvedValue({ credential: { idToken: 'tok-1' } });
    mockSignInWithCredential.mockResolvedValue({ user: { uid: 'u1' } });

    const result = await signInWithGoogleNative();

    expect(result.status).toBe('success');
    expect(mockPluginSignInWithGoogle).toHaveBeenCalledTimes(1);
  });
});
