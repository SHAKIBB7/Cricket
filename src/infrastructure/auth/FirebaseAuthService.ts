import {
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut,
  onAuthStateChanged,
  updateProfile,
  sendEmailVerification,
  User,
  NextOrObserver,
  UserCredential,
} from 'firebase/auth';
import {
  auth,
  googleAuthProvider,
  checkFirebaseConfigured,
  getFirebaseConfigDiagnostics,
} from './firebase';
import { UserProfileService, UserProfileData } from './UserProfileService';
import { FeatureHubRepository } from '../storage/FeatureHubRepository';
import { GoogleDriveService } from '../storage/GoogleDriveService';
import { isEmbeddedWebView } from '@/lib/platform';
import { signInWithGoogleNative } from './nativeGoogleSignIn';

export interface AuthActionResult {
  success: boolean;
  user?: User;
  profile?: UserProfileData;
  error?: string;
  cancelled?: boolean;
}

export class FirebaseAuthService {
  /**
   * Translates Firebase Auth error codes into human-friendly messages.
   */
  static formatAuthError(error: any): { message: string; cancelled: boolean } {
    const code = error?.code || '';
    switch (code) {
      case 'auth/popup-closed-by-user':
        return {
          message: 'Sign-in was cancelled before completion.',
          cancelled: true,
        };
      case 'auth/cancelled-popup-request':
        return {
          message: 'Sign-in window was closed by a newer request.',
          cancelled: true,
        };
      case 'auth/redirect-cancelled-by-user':
        return {
          message: 'Sign-in was cancelled before completion.',
          cancelled: true,
        };
      case 'auth/popup-blocked':
        return {
          message: 'The sign-in popup was blocked by your browser. Please allow popups for this site.',
          cancelled: false,
        };
      case 'auth/email-already-in-use':
        return {
          message: 'This email is already in use. Please sign in or use a different email.',
          cancelled: false,
        };
      case 'auth/invalid-email':
        return {
          message: 'Please enter a valid email address.',
          cancelled: false,
        };
      case 'auth/weak-password':
        return {
          message: 'Password must be at least 6 characters long.',
          cancelled: false,
        };
      case 'auth/user-not-found':
      case 'auth/wrong-password':
      case 'auth/invalid-credential':
      case 'auth/invalid-login-credentials':
        return {
          message: 'Invalid email or password. Please verify your credentials and try again.',
          cancelled: false,
        };
      case 'auth/too-many-requests':
        return {
          message: 'Too many unsuccessful attempts. Access has been temporarily paused. Try again later or reset password.',
          cancelled: false,
        };
      case 'auth/user-disabled':
        return {
          message: 'This account has been disabled by an administrator.',
          cancelled: false,
        };
      case 'auth/network-request-failed':
        return {
          message: 'Network error. Please check your internet connection.',
          cancelled: false,
        };
      case 'auth/requires-recent-login':
        return {
          message: 'This sensitive action requires recent authentication. Please sign in again.',
          cancelled: false,
        };
      case 'auth/user-token-expired':
        return {
          message: 'Your login session has expired. Please sign in again.',
          cancelled: false,
        };
      case 'auth/account-exists-with-different-credential':
        return {
          message: 'An account already exists with the same email address but different sign-in credentials.',
          cancelled: false,
        };
      case 'auth/credential-already-in-use':
        return {
          message: 'This credential is already associated with a different user account.',
          cancelled: false,
        };
      case 'auth/invalid-verification-code':
        return {
          message: 'The verification code entered is invalid or has expired.',
          cancelled: false,
        };
      case 'auth/invalid-verification-id':
        return {
          message: 'The verification ID is invalid.',
          cancelled: false,
        };
      case 'auth/quota-exceeded':
        return {
          message: 'Authentication service quota exceeded. Please try again later.',
          cancelled: false,
        };
      case 'auth/unauthorized-domain':
        return {
          message: 'This domain is not authorized for OAuth in Firebase Console. Add your production domain in Firebase Console > Authentication > Settings > Authorized domains.',
          cancelled: false,
        };
      case 'auth/operation-not-allowed':
        return {
          message: 'This authentication provider is not enabled in Firebase Console. Please enable it under Authentication > Sign-in method.',
          cancelled: false,
        };
      default:
        // Raw SDK errors or internal URLs/tokens are strictly sanitized
        return {
          message: 'An unexpected authentication error occurred. Please try again later.',
          cancelled: false,
        };
    }
  }

  /** Shared tail of both Google flows: profile sync after a credential resolves. */
  private static async completeGoogleSignIn(userCredential: UserCredential): Promise<AuthActionResult> {
    const user = userCredential.user;

    // Sync or create profile document in Firestore and local Dexie
    const profile = await UserProfileService.syncOrCreateUserProfile({
      uid: user.uid,
      displayName: user.displayName,
      email: user.email,
      photoURL: user.photoURL,
    });

    return {
      success: true,
      user,
      profile,
    };
  }

  /**
   * Initiates Google Sign-In with session persistence.
   *
   * Bug hunt P-1: the popup flow cannot work inside an embedded
   * WebView (Capacitor wrapper) — Google rejects OAuth from
   * embedded user agents (disallowed_useragent) and the wrapper
   * gives popups no home. Inside a detected wrapper we go
   * straight to signInWithRedirect; the result is collected by
   * completeRedirectSignIn() when the app reloads. The same
   * redirect fallback applies when a regular browser blocks the
   * popup (auth/popup-blocked). On success of the redirect call
   * the page navigates away, so the returned result only
   * surfaces if navigation was somehow prevented.
   *
   * AF programme (2026-11-28): inside the native wrapper the
   * redirect flow does not complete properly, so the wrapper
   * branch now attempts NATIVE Google sign-in FIRST (system
   * account picker via @capacitor-firebase/authentication,
   * bridged into this same web Auth instance — see
   * nativeGoogleSignIn.ts). A native failure surfaces a normal
   * error result and NEVER falls through to the redirect flow
   * inside the wrapper. The redirect path below only remains
   * for the defensive 'not-native' case (an embedded WebView
   * without the native bridge). Web behaviour is unchanged.
   */
  static async signInWithGoogle(): Promise<AuthActionResult> {
    if (!checkFirebaseConfigured()) {
      return {
        success: false,
        error: getFirebaseConfigDiagnostics().diagnosticMessage,
      };
    }

    if (isEmbeddedWebView()) {
      const native = await signInWithGoogleNative();
      if (native.status === 'success') {
        // P3-4: the credential has already signed the user in at
        // this point — a profile-sync throw inside
        // completeGoogleSignIn must surface as a normal error
        // result (same handling as completeRedirectSignIn),
        // never as an unhandled rejection that leaves a silent
        // half-session with no toast.
        try {
          return await this.completeGoogleSignIn(native.userCredential);
        } catch (err: any) {
          const { message, cancelled } = this.formatAuthError(err);
          return { success: false, error: message, cancelled };
        }
      }
      if (native.status === 'error') {
        if (native.cancelled) {
          return { success: false, cancelled: true };
        }
        const { message } = this.formatAuthError({ code: native.code });
        return { success: false, error: message, cancelled: false };
      }
      // native.status === 'not-native': embedded WebView without
      // the native bridge — keep the P-1 redirect behaviour.
      try {
        await signInWithRedirect(auth, googleAuthProvider);
        return { success: false, cancelled: true };
      } catch (err: any) {
        const { message, cancelled } = this.formatAuthError(err);
        return { success: false, error: message, cancelled };
      }
    }

    try {
      const userCredential = await signInWithPopup(auth, googleAuthProvider);
      return await this.completeGoogleSignIn(userCredential);
    } catch (err: any) {
      if (err?.code === 'auth/popup-blocked') {
        try {
          await signInWithRedirect(auth, googleAuthProvider);
          return { success: false, cancelled: true };
        } catch (redirectErr: any) {
          const { message, cancelled } = this.formatAuthError(redirectErr);
          return { success: false, error: message, cancelled };
        }
      }
      const { message, cancelled } = this.formatAuthError(err);
      return {
        success: false,
        error: message,
        cancelled,
      };
    }
  }

  /**
   * Collects the result of a redirect-based Google sign-in
   * (P-1) once the app reloads back from the provider. Called
   * once at app init from AuthContext. Returns null when no
   * redirect is pending — the common case, and a no-op in
   * unconfigured environments.
   */
  static async completeRedirectSignIn(): Promise<AuthActionResult | null> {
    if (!checkFirebaseConfigured()) {
      return null;
    }

    try {
      const userCredential = await getRedirectResult(auth);
      if (!userCredential) return null;
      return await this.completeGoogleSignIn(userCredential);
    } catch (err: any) {
      const { message, cancelled } = this.formatAuthError(err);
      return { success: false, error: message, cancelled };
    }
  }

  /**
   * Signs in an existing user using Email and Password.
   */
  static async signInWithEmail(email: string, password: string): Promise<AuthActionResult> {
    const emailValidation = UserProfileService.validateEmail(email);
    if (!emailValidation.isValid) {
      return { success: false, error: emailValidation.error };
    }
    if (!password) {
      return { success: false, error: 'Password is required.' };
    }

    if (!checkFirebaseConfigured()) {
      return {
        success: false,
        error: getFirebaseConfigDiagnostics().diagnosticMessage,
      };
    }

    try {
      const userCredential = await signInWithEmailAndPassword(auth, emailValidation.normalized, password);
      const user = userCredential.user;

      const profile = await UserProfileService.syncOrCreateUserProfile({
        uid: user.uid,
        displayName: user.displayName,
        email: user.email,
        photoURL: user.photoURL,
      });

      return {
        success: true,
        user,
        profile,
      };
    } catch (err: any) {
      const { message, cancelled } = this.formatAuthError(err);
      return {
        success: false,
        error: message,
        cancelled,
      };
    }
  }

  /**
   * Registers a new user account using Email, Password, and optional Display Name.
   */
  static async signUpWithEmail(
    email: string,
    password: string,
    displayName?: string
  ): Promise<AuthActionResult> {
    const emailValidation = UserProfileService.validateEmail(email);
    if (!emailValidation.isValid) {
      return { success: false, error: emailValidation.error };
    }
    if (!password || password.length < 6) {
      return { success: false, error: 'Password must be at least 6 characters long.' };
    }

    let normalizedName: string | undefined = undefined;
    if (displayName && displayName.trim()) {
      const validation = UserProfileService.validateDisplayName(displayName);
      if (!validation.isValid) {
        return { success: false, error: validation.error };
      }
      normalizedName = validation.normalized;
    }

    if (!checkFirebaseConfigured()) {
      return {
        success: false,
        error: getFirebaseConfigDiagnostics().diagnosticMessage,
      };
    }

    try {
      const userCredential = await createUserWithEmailAndPassword(auth, emailValidation.normalized, password);
      const user = userCredential.user;

      // Update Auth profile if name provided
      if (normalizedName) {
        try {
          await updateProfile(user, { displayName: normalizedName });
        } catch (e: any) {
          console.warn('[FirebaseAuthService] Could not update auth client profile directly:', e?.code || 'auth/update-failed');
        }
      }

      // Sync or create profile document in Firestore and local Dexie
      const profile = await UserProfileService.syncOrCreateUserProfile({
        uid: user.uid,
        displayName: normalizedName || emailValidation.normalized.split('@')[0],
        email: user.email,
        photoURL: null,
      });

      return {
        success: true,
        user,
        profile,
      };
    } catch (err: any) {
      const { message, cancelled } = this.formatAuthError(err);
      return {
        success: false,
        error: message,
        cancelled,
      };
    }
  }

  /**
   * Sends a password reset email to the specified address.
   */
  static async sendPasswordReset(email: string): Promise<{ success: boolean; error?: string }> {
    const emailValidation = UserProfileService.validateEmail(email);
    if (!emailValidation.isValid) {
      return { success: false, error: emailValidation.error };
    }

    if (!checkFirebaseConfigured()) {
      return {
        success: false,
        error: getFirebaseConfigDiagnostics().diagnosticMessage,
      };
    }

    try {
      await sendPasswordResetEmail(auth, emailValidation.normalized);
      return { success: true };
    } catch (err: any) {
      const code = err?.code || '';
      // Mitigate email enumeration: do not disclose whether an account exists
      if (
        code === 'auth/user-not-found' ||
        code === 'auth/invalid-credential' ||
        code === 'auth/invalid-login-credentials'
      ) {
        return { success: true };
      }
      const { message } = this.formatAuthError(err);
      return { success: false, error: message };
    }
  }

  /**
   * Signs out the current user, purges in-memory Google Drive tokens, and clears local profile session.
   * Dexie match data, scores, squads, and tournaments are fully preserved.
   */
  static async signOutUser(): Promise<{ success: boolean; error?: string }> {
    try {
      // 1. Purge ephemeral in-memory Google Drive access tokens
      GoogleDriveService.clearCachedToken();

      // 2. Sign out of Firebase Auth if configured
      if (checkFirebaseConfigured()) {
        await signOut(auth);
      }

      // 3. Clear active profile session in Dexie
      await FeatureHubRepository.clearProfile();

      return { success: true };
    } catch (err: any) {
      const code = err?.code || 'auth/sign-out-failed';
      console.warn(`[FirebaseAuthService] Sign out failure code: ${code}`);
      return { success: false, error: 'Failed to sign out. Please try again.' };
    }
  }

  /**
   * Updates display name on both Firebase Auth profile and Cloud Firestore.
   */
  static async updateDisplayName(newDisplayName: string): Promise<UserProfileData> {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      throw new Error('No user is currently signed in.');
    }

    const validation = UserProfileService.validateDisplayName(newDisplayName);
    if (!validation.isValid) {
      throw new Error(validation.error);
    }

    // 1. Update Firebase Auth client profile
    try {
      await Promise.race([updateProfile(currentUser, { displayName: validation.normalized }), new Promise((_, reject) => setTimeout(() => reject(new Error('cloud-timeout')), 6000))]);
    } catch (e: any) {
      console.warn('[FirebaseAuthService] Could not update auth client profile directly:', e?.code || 'auth/update-failed');
    }

    // 2. Update Firestore and Dexie
    return await UserProfileService.updateDisplayName(currentUser.uid, validation.normalized);
  }

  /**
   * Updates photo URL on both Firebase Auth profile and Cloud Firestore/Dexie.
   */
  static async updatePhotoURL(newPhotoURL: string | null): Promise<UserProfileData> {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      throw new Error('No user is currently signed in.');
    }

    try {
      await Promise.race([updateProfile(currentUser, { photoURL: newPhotoURL }), new Promise((_, reject) => setTimeout(() => reject(new Error('cloud-timeout')), 6000))]);
    } catch (e: any) {
      console.warn('[FirebaseAuthService] Could not update auth client photoURL directly:', e?.code || 'auth/update-failed');
    }

    return await UserProfileService.updatePhotoURL(currentUser.uid, newPhotoURL);
  }

  /**
   * Sends an email verification to the currently signed in user.
   */
  static async sendEmailVerification(): Promise<{ success: boolean; error?: string }> {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      return { success: false, error: 'No user is currently signed in.' };
    }

    if (!checkFirebaseConfigured()) {
      return {
        success: false,
        error: getFirebaseConfigDiagnostics().diagnosticMessage,
      };
    }

    try {
      await sendEmailVerification(currentUser);
      return { success: true };
    } catch (err: any) {
      const { message } = this.formatAuthError(err);
      return { success: false, error: message };
    }
  }

  /**
   * Registers a listener for authentication state changes and session restoration.
   * In unconfigured environments, immediately returns a safe no-op subscription without touching network.
   */
  static onAuthStateChanged(observer: NextOrObserver<User>): () => void {
    if (!checkFirebaseConfigured()) {
      if (typeof observer === 'function') {
        observer(null);
      } else if (observer && typeof observer.next === 'function') {
        observer.next(null);
      }
      return () => {};
    }
    return onAuthStateChanged(auth, observer);
  }

  /**
   * Returns current authenticated user or null.
   */
  static getCurrentUser(): User | null {
    if (!checkFirebaseConfigured()) {
      return null;
    }
    return auth.currentUser;
  }

  /**
   * Claims all unowned or guest local records (matches, teams, tournaments, grounds) in IndexedDB,
   * reassigning them to the authenticated user UID and queuing cloud synchronization mutations.
   * Preserves records explicitly belonging to other users.
   */
  static async claimGuestRecords(uid: string): Promise<{
    matchesClaimed: number;
    teamsClaimed: number;
    tournamentsClaimed: number;
    groundsClaimed: number;
  }> {
    if (!uid) {
      return { matchesClaimed: 0, teamsClaimed: 0, tournamentsClaimed: 0, groundsClaimed: 0 };
    }

    const { db } = await import('../database/dexie-db');
    const { SyncEngine } = await import('../sync/SyncEngine');

    // Production Readiness 2026-12-16 (B5): never claim a
    // conflict branch or a LOCAL_ONLY record. Claiming a branch
    // queued it as a REAL match under the new uid; claiming
    // LOCAL_ONLY uploaded a record the user deliberately kept
    // on-device. Claimed records are restamped so the claim is
    // the newest version in LWW (an unstamped claim lost to the
    // cloud copy it was meant to replace).
    const claimable = (r: {
      id: string;
      syncStatus?: string;
      isConflictBranch?: boolean;
    }): boolean =>
      r.syncStatus !== 'CONFLICT' &&
      r.syncStatus !== 'LOCAL_ONLY' &&
      r.isConflictBranch !== true &&
      !r.id.includes('_local_conflict_');
    const claimedAt = new Date().toISOString();

    let matchesClaimed = 0;
    let teamsClaimed = 0;
    let tournamentsClaimed = 0;
    let groundsClaimed = 0;

    // 1. Matches: unowned or guest
    const guestMatches = await db.matches
      .filter((m) => !m.userId || m.userId === 'guest')
      .toArray();
    for (const gm of guestMatches) {
      if (!claimable(gm)) continue;
      gm.userId = uid;
      gm.syncStatus = 'PENDING';
      gm.updatedAt = claimedAt;
      await db.matches.put(gm);
      // P3-M4 follow-up: a failed queue write is recorded
      // durably instead of leaving the claim silently unsynced.
      const queuedMatch = await SyncEngine.queueMutation('UPSERT_MATCH', gm, gm.id);
      if (!queuedMatch) {
        await SyncEngine.recordQueueFailure(gm.id, 'UPSERT_MATCH');
      }
      matchesClaimed++;
    }

    // 2. Teams: unowned or guest
    const guestTeams = await db.teams
      .filter((t) => !t.userId || t.userId === 'guest')
      .toArray();
    for (const gt of guestTeams) {
      if (!claimable(gt)) continue;
      gt.userId = uid;
      gt.syncStatus = 'PENDING';
      gt.updatedAt = claimedAt;
      await db.teams.put(gt);
      const queuedTeam = await SyncEngine.queueMutation('UPSERT_TEAM', gt, gt.id);
      if (!queuedTeam) {
        await SyncEngine.recordQueueFailure(gt.id, 'UPSERT_TEAM');
      }
      teamsClaimed++;
    }

    // 3. Tournaments: unowned or guest
    const guestTourneys = await db.tournaments
      .filter((t) => !t.userId || t.userId === 'guest')
      .toArray();
    for (const gtr of guestTourneys) {
      if (!claimable(gtr)) continue;
      gtr.userId = uid;
      gtr.syncStatus = 'PENDING';
      gtr.updatedAt = claimedAt;
      await db.tournaments.put(gtr);
      const queuedTournament = await SyncEngine.queueMutation('UPSERT_TOURNAMENT', gtr, gtr.id);
      if (!queuedTournament) {
        await SyncEngine.recordQueueFailure(gtr.id, 'UPSERT_TOURNAMENT');
      }
      tournamentsClaimed++;
    }

    // 4. Grounds: unowned or guest
    const guestGrounds = await db.grounds
      .filter((g) => !g.userId || g.userId === 'guest')
      .toArray();
    for (const gg of guestGrounds) {
      if (!claimable(gg)) continue;
      gg.userId = uid;
      gg.syncStatus = 'PENDING';
      gg.updatedAt = claimedAt;
      await db.grounds.put(gg);
      const queuedGround = await SyncEngine.queueMutation('UPSERT_GROUND', gg, gg.id);
      if (!queuedGround) {
        await SyncEngine.recordQueueFailure(gg.id, 'UPSERT_GROUND');
      }
      groundsClaimed++;
    }

    return {
      matchesClaimed,
      teamsClaimed,
      tournamentsClaimed,
      groundsClaimed,
    };
  }
}
