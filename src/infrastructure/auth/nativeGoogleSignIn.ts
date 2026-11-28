import { GoogleAuthProvider, signInWithCredential, UserCredential } from 'firebase/auth';
import { auth } from './firebase';
import { isNativeWrapper } from '@/lib/platform';

/**
 * Native Google sign-in bridge for the Capacitor shell
 * (AF programme, 2026-11-28).
 *
 * Why this exists: the P-1 fix (2026-11-12) sends wrapper sign-in
 * straight to signInWithRedirect because Google blocks OAuth in
 * embedded WebViews — but inside the Android app that redirect
 * flow does not complete properly. The native path instead opens
 * the system account picker via @capacitor-firebase/authentication
 * (native Google Sign-In SDK), takes the returned Google ID token,
 * and bridges it into the EXISTING web Firebase Auth instance via
 * GoogleAuthProvider.credential() + signInWithCredential(). The
 * AuthContext / session behaviour downstream is unchanged.
 *
 * Defensive by design — the native side is NOT configured yet:
 * the plugin needs a native FirebaseApp, which only exists once
 * android/app/google-services.json is added (owner step, see
 * ANDROID_GOOGLE_SIGNIN_OWNER_STEPS.md). Until then — and for any
 * other failure (plugin missing, picker cancelled, no ID token) —
 * this function resolves to a typed failure result. It NEVER
 * throws, and callers must NEVER fall through to the web redirect
 * flow on a native failure.
 *
 * The plugin is loaded with a dynamic import() ONLY inside the
 * native branch, so web bundles never include it eagerly and web
 * sign-in behaviour is completely untouched.
 */
export type NativeGoogleSignInResult =
  | { status: 'not-native' }
  | { status: 'success'; userCredential: UserCredential }
  | { status: 'error'; code: string; message: string; cancelled: boolean };

/** Plugin / Google Sign-In cancellation surfaces as a "cancel"-flavoured code or message (e.g. ApiException 12501). */
function looksCancelled(code: string, message: string): boolean {
  return /cancel/i.test(code) || /cancel/i.test(message) || code === '12501';
}

export async function signInWithGoogleNative(): Promise<NativeGoogleSignInResult> {
  if (!isNativeWrapper()) {
    return { status: 'not-native' };
  }

  try {
    const { FirebaseAuthentication } = await import('@capacitor-firebase/authentication');

    // skipNativeAuth: the plugin must ONLY run the native account
    // picker and hand back the credential — the web Firebase Auth
    // instance below remains the single session owner, so nothing
    // signs in on the native layer behind AuthContext's back.
    const result = await FirebaseAuthentication.signInWithGoogle({ skipNativeAuth: true });

    const idToken = result?.credential?.idToken;
    if (!idToken) {
      return {
        status: 'error',
        code: 'native/missing-id-token',
        message: 'Native Google sign-in did not return an ID token.',
        cancelled: false,
      };
    }

    const credential = GoogleAuthProvider.credential(idToken);
    const userCredential = await signInWithCredential(auth, credential);
    return { status: 'success', userCredential };
  } catch (err: any) {
    const code = typeof err?.code === 'string' && err.code ? err.code : 'native/sign-in-failed';
    const message = typeof err?.message === 'string' && err.message ? err.message : 'Native Google sign-in failed.';
    return {
      status: 'error',
      code,
      message,
      cancelled: looksCancelled(code, message),
    };
  }
}
