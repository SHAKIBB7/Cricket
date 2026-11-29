import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * Wiring of the native Google sign-in bridge into
 * FirebaseAuthService.signInWithGoogle (AF programme, 2026-11-28).
 *
 * Inside the wrapper the native path is attempted FIRST:
 *  - success → the shared profile-sync tail runs, no redirect;
 *  - error → a normal error result, and crucially NO fallthrough
 *    to signInWithRedirect / signInWithPopup inside the wrapper;
 *  - cancelled → the silent cancelled result;
 *  - 'not-native' (embedded WebView without the native bridge)
 *    → the P-1 redirect behaviour is preserved.
 */

const mockNativeSignIn = vi.fn();
const mockSignInWithRedirect = vi.fn();
const mockSignInWithPopup = vi.fn();
const mockSyncProfile = vi.fn();

vi.mock('@/lib/platform', () => ({
  isEmbeddedWebView: () => true,
  isNativeWrapper: () => true,
}));

vi.mock('../infrastructure/auth/nativeGoogleSignIn', () => ({
  signInWithGoogleNative: (...args: any[]) => mockNativeSignIn(...args),
}));

vi.mock('../infrastructure/auth/firebase', () => ({
  auth: { __stubAuth: true },
  googleAuthProvider: { providerId: 'google.com' },
  checkFirebaseConfigured: () => true,
  getFirebaseConfigDiagnostics: () => ({ diagnosticMessage: 'not configured' }),
}));

vi.mock('firebase/auth', () => ({
  signInWithPopup: (...args: any[]) => mockSignInWithPopup(...args),
  signInWithRedirect: (...args: any[]) => mockSignInWithRedirect(...args),
  getRedirectResult: vi.fn().mockResolvedValue(null),
  signInWithEmailAndPassword: vi.fn(),
  createUserWithEmailAndPassword: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
  signOut: vi.fn(),
  onAuthStateChanged: vi.fn(),
  updateProfile: vi.fn(),
  sendEmailVerification: vi.fn(),
}));

vi.mock('../infrastructure/auth/UserProfileService', () => ({
  UserProfileService: {
    syncOrCreateUserProfile: (...args: any[]) => mockSyncProfile(...args),
    validateEmail: (email: string) => ({ isValid: true, normalized: email }),
    validateDisplayName: (name: string) => ({ isValid: true, normalized: name }),
  },
}));

vi.mock('../infrastructure/storage/FeatureHubRepository', () => ({
  FeatureHubRepository: { clearProfile: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock('../infrastructure/storage/GoogleDriveService', () => ({
  GoogleDriveService: { clearCachedToken: vi.fn() },
}));

import { FirebaseAuthService } from '../infrastructure/auth/FirebaseAuthService';

describe('FirebaseAuthService.signInWithGoogle — native wrapper wiring', () => {
  beforeEach(() => {
    mockNativeSignIn.mockReset();
    mockSignInWithRedirect.mockReset();
    mockSignInWithPopup.mockReset();
    mockSyncProfile.mockReset();
    mockSyncProfile.mockResolvedValue({ uid: 'uid-native-1', displayName: 'Native User' });
  });

  it('completes sign-in via the native bridge without any redirect or popup', async () => {
    mockNativeSignIn.mockResolvedValue({
      status: 'success',
      userCredential: {
        user: {
          uid: 'uid-native-1',
          displayName: 'Native User',
          email: 'native@example.com',
          photoURL: null,
        },
      },
    });

    const result = await FirebaseAuthService.signInWithGoogle();

    expect(result.success).toBe(true);
    expect(result.user?.uid).toBe('uid-native-1');
    expect(mockSyncProfile).toHaveBeenCalledTimes(1);
    expect(mockSignInWithRedirect).not.toHaveBeenCalled();
    expect(mockSignInWithPopup).not.toHaveBeenCalled();
  });

  it('surfaces an error on native failure and never falls through to redirect', async () => {
    mockNativeSignIn.mockResolvedValue({
      status: 'error',
      code: 'native/sign-in-failed',
      message: 'Default FirebaseApp is not initialized in this process.',
      cancelled: false,
    });

    const result = await FirebaseAuthService.signInWithGoogle();

    expect(result.success).toBe(false);
    expect(result.error).toBe('An unexpected authentication error occurred. Please try again later.');
    expect(result.cancelled).toBe(false);
    expect(mockSignInWithRedirect).not.toHaveBeenCalled();
    expect(mockSignInWithPopup).not.toHaveBeenCalled();
  });

  it('returns the silent cancelled result when the user cancels the picker', async () => {
    mockNativeSignIn.mockResolvedValue({
      status: 'error',
      code: '12501',
      message: 'The user cancelled the sign-in flow.',
      cancelled: true,
    });

    const result = await FirebaseAuthService.signInWithGoogle();

    expect(result.success).toBe(false);
    expect(result.cancelled).toBe(true);
    expect(result.error).toBeUndefined();
    expect(mockSignInWithRedirect).not.toHaveBeenCalled();
    expect(mockSignInWithPopup).not.toHaveBeenCalled();
  });

  it('surfaces a profile-sync failure after native success as an error result, not a throw (P3-4)', async () => {
    mockNativeSignIn.mockResolvedValue({
      status: 'success',
      userCredential: {
        user: {
          uid: 'uid-native-1',
          displayName: 'Native User',
          email: 'native@example.com',
          photoURL: null,
        },
      },
    });
    // The user IS signed in by now (signInWithCredential succeeded);
    // only the Firestore profile sync fails (flaky connection).
    mockSyncProfile.mockRejectedValue(new Error('Firestore unreachable'));

    // Must RESOLVE with a formatted error result — on the old code
    // this rejected and propagated as an unhandled rejection
    // through AuthContext to the profile page.
    const result = await FirebaseAuthService.signInWithGoogle();

    expect(result.success).toBe(false);
    expect(result.error).toBe('An unexpected authentication error occurred. Please try again later.');
    expect(result.cancelled).toBe(false);
    expect(mockSignInWithRedirect).not.toHaveBeenCalled();
    expect(mockSignInWithPopup).not.toHaveBeenCalled();
  });

  it('keeps the P-1 redirect path for an embedded WebView without the native bridge', async () => {
    mockNativeSignIn.mockResolvedValue({ status: 'not-native' });
    mockSignInWithRedirect.mockResolvedValue(undefined);

    const result = await FirebaseAuthService.signInWithGoogle();

    expect(mockSignInWithRedirect).toHaveBeenCalledTimes(1);
    expect(mockSignInWithPopup).not.toHaveBeenCalled();
    expect(result).toEqual({ success: false, cancelled: true });
  });
});
