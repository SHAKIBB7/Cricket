import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * Native Google sign-in bridge (AF programme, 2026-11-28).
 *
 * Covers src/infrastructure/auth/nativeGoogleSignIn.ts:
 *  - web (not the native wrapper) → 'not-native', plugin untouched;
 *  - native success → the plugin's ID token is bridged into the web
 *    Firebase Auth instance via GoogleAuthProvider.credential() +
 *    signInWithCredential();
 *  - native failure / cancellation / missing token → typed error
 *    result, never a throw.
 */

let mockIsNativeWrapper = false;
const mockPluginSignInWithGoogle = vi.fn();
const mockCredential = vi.fn((idToken: string) => ({ providerId: 'google.com', _idToken: idToken }));
const mockSignInWithCredential = vi.fn();

vi.mock('@/lib/platform', () => ({
  isNativeWrapper: () => mockIsNativeWrapper,
}));

vi.mock('@capacitor-firebase/authentication', () => ({
  FirebaseAuthentication: {
    signInWithGoogle: (...args: any[]) => mockPluginSignInWithGoogle(...args),
  },
}));

vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: {
    credential: (idToken: string) => mockCredential(idToken),
  },
  signInWithCredential: (...args: any[]) => mockSignInWithCredential(...args),
}));

vi.mock('../infrastructure/auth/firebase', () => ({
  auth: { __stubAuth: true },
}));

import { signInWithGoogleNative } from '../infrastructure/auth/nativeGoogleSignIn';
import { auth as mockAuthInstance } from '../infrastructure/auth/firebase';

describe('signInWithGoogleNative', () => {
  beforeEach(() => {
    mockIsNativeWrapper = false;
    mockPluginSignInWithGoogle.mockReset();
    mockCredential.mockClear();
    mockSignInWithCredential.mockReset();
  });

  it('returns not-native on web and never touches the plugin', async () => {
    mockIsNativeWrapper = false;

    const result = await signInWithGoogleNative();

    expect(result).toEqual({ status: 'not-native' });
    expect(mockPluginSignInWithGoogle).not.toHaveBeenCalled();
    expect(mockSignInWithCredential).not.toHaveBeenCalled();
  });

  it('bridges the native ID token into web Firebase Auth on native success', async () => {
    mockIsNativeWrapper = true;
    mockPluginSignInWithGoogle.mockResolvedValue({
      credential: { idToken: 'google-id-token-123' },
    });
    const fakeUserCredential = { user: { uid: 'uid-native-1' } };
    mockSignInWithCredential.mockResolvedValue(fakeUserCredential);

    const result = await signInWithGoogleNative();

    // Native picker only — the plugin must not sign in natively.
    expect(mockPluginSignInWithGoogle).toHaveBeenCalledTimes(1);
    expect(mockPluginSignInWithGoogle).toHaveBeenCalledWith({ skipNativeAuth: true });
    // Credential built from the returned ID token, signed into the
    // existing web auth instance.
    expect(mockCredential).toHaveBeenCalledWith('google-id-token-123');
    expect(mockSignInWithCredential).toHaveBeenCalledTimes(1);
    expect(mockSignInWithCredential.mock.calls[0][0]).toBe(mockAuthInstance);
    expect(mockSignInWithCredential.mock.calls[0][1]).toEqual({
      providerId: 'google.com',
      _idToken: 'google-id-token-123',
    });
    expect(result).toEqual({ status: 'success', userCredential: fakeUserCredential });
  });

  it('resolves to a typed error (no throw) when the native call fails', async () => {
    mockIsNativeWrapper = true;
    // The expected failure until google-services.json is in place:
    // no native FirebaseApp is configured yet.
    mockPluginSignInWithGoogle.mockRejectedValue(
      new Error('Default FirebaseApp is not initialized in this process.'),
    );

    const result = await signInWithGoogleNative();

    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.cancelled).toBe(false);
      expect(result.message).toContain('Default FirebaseApp is not initialized');
    }
    expect(mockSignInWithCredential).not.toHaveBeenCalled();
  });

  it('marks user cancellation as cancelled, still without throwing (real plugin shape)', async () => {
    mockIsNativeWrapper = true;
    // The REAL shape the installed plugin (6.3.1) produces for a
    // picker cancel (bug hunt 3, P3-2): createErrorCode() returns
    // null for a Google ApiException, so the rejection carries NO
    // code at all — the 12501 (SIGN_IN_CANCELLED) status survives
    // only in the message, the ApiException's "<code>: <msg>"
    // string form. (The previous version of this test mocked
    // code:'12501', a shape the plugin never emits.)
    const cancelErr: any = new Error('12501: ');
    mockPluginSignInWithGoogle.mockRejectedValue(cancelErr);

    const result = await signInWithGoogleNative();

    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.cancelled).toBe(true);
      expect(result.code).toBe('native/sign-in-failed');
    }
    expect(mockSignInWithCredential).not.toHaveBeenCalled();
  });

  it('also detects cancellation in the Status.toString() message form', async () => {
    mockIsNativeWrapper = true;
    // Newer Play Services builds stringify the ApiException status
    // symbolically instead of numerically.
    const cancelErr: any = new Error('Status{statusCode=SIGN_IN_CANCELLED, resolution=null}');
    mockPluginSignInWithGoogle.mockRejectedValue(cancelErr);

    const result = await signInWithGoogleNative();

    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.cancelled).toBe(true);
    }
    expect(mockSignInWithCredential).not.toHaveBeenCalled();
  });

  it('does not misclassify a non-cancel ApiException (e.g. DEVELOPER_ERROR 10) as cancelled', async () => {
    mockIsNativeWrapper = true;
    const devErr: any = new Error('10: ');
    mockPluginSignInWithGoogle.mockRejectedValue(devErr);

    const result = await signInWithGoogleNative();

    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.cancelled).toBe(false);
    }
    expect(mockSignInWithCredential).not.toHaveBeenCalled();
  });

  it('errors when the native result carries no ID token', async () => {
    mockIsNativeWrapper = true;
    mockPluginSignInWithGoogle.mockResolvedValue({ credential: {} });

    const result = await signInWithGoogleNative();

    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.code).toBe('native/missing-id-token');
      expect(result.cancelled).toBe(false);
    }
    expect(mockSignInWithCredential).not.toHaveBeenCalled();
  });

  it('propagates a web signInWithCredential failure as a typed error', async () => {
    mockIsNativeWrapper = true;
    mockPluginSignInWithGoogle.mockResolvedValue({
      credential: { idToken: 'google-id-token-xyz' },
    });
    const authErr: any = new Error('Invalid credential');
    authErr.code = 'auth/invalid-credential';
    mockSignInWithCredential.mockRejectedValue(authErr);

    const result = await signInWithGoogleNative();

    expect(result.status).toBe('error');
    if (result.status === 'error') {
      expect(result.code).toBe('auth/invalid-credential');
      expect(result.cancelled).toBe(false);
    }
  });
});
