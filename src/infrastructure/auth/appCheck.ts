/**
 * Firebase App Check — International Standard Programme, Phase 0.1
 * (client half, MONITOR mode).
 *
 * What this does: when the build carries a reCAPTCHA Enterprise (Fraud Defense) site key,
 * the browser client registers with App Check and starts attaching
 * attestation tokens to Firebase requests. Registration and
 * enforcement live entirely on the console side; with enforcement
 * off (monitor mode) tokens are observed, never required — so this
 * changes nothing about who can use the app today.
 *
 * Design constraints, same as the rest of the optional-integration
 * stack (see LivePushService's VAPID gating):
 * - Env-gated: no NEXT_PUBLIC_APPCHECK_SITE_KEY in the build →
 *   App Check is simply off and the app behaves exactly as before
 *   (local dev, the Capacitor shell build, forks).
 * - Browser-only: a no-op on the server, where firebase.ts is also
 *   imported by API routes.
 * - It must NEVER break startup: initialisation is wrapped so any
 *   failure is swallowed (warned in development only).
 */
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { app } from './firebase';

let appCheckInitialised = false;

/**
 * The build's App Check (reCAPTCHA Enterprise (Fraud Defense)) site key, or null when App
 * Check is not set up. Read at call time, mirroring
 * LivePushService.getVapidPublicKey().
 */
export function getAppCheckSiteKey(): string | null {
  const key = process.env.NEXT_PUBLIC_APPCHECK_SITE_KEY;
  return typeof key === 'string' && key.trim().length > 0 ? key.trim() : null;
}

function isLocalhost(): boolean {
  const host = window.location?.hostname;
  return host === 'localhost' || host === '127.0.0.1';
}

/**
 * Initialise App Check once, if configured. Idempotent and safe to
 * call from anywhere; invoked exactly once by firebase.ts right
 * after the app instance exists.
 */
export function initAppCheck(): void {
  if (appCheckInitialised) return;
  if (typeof window === 'undefined') return;

  const siteKey = getAppCheckSiteKey();
  if (!siteKey) return;

  // Mark before attempting: a failed init must not be retried on
  // every import, and a second call is always a no-op.
  appCheckInitialised = true;

  try {
    if (isLocalhost()) {
      // Local development cannot pass reCAPTCHA attestation, so
      // hand the SDK a debug token instead (registered per-browser
      // in the Firebase console). `self` is the global scope in
      // every browser context, i.e. globalThis; production
      // hostnames never reach this line.
      (globalThis as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean })
        .FIREBASE_APPCHECK_DEBUG_TOKEN = true;
    }
    initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(siteKey),
      isTokenAutoRefreshEnabled: true,
    });
  } catch (err) {
    // App Check is an attestation layer, never a startup
    // dependency — scoring/offline mode must boot regardless.
    if (process.env.NODE_ENV === 'development') {
      console.warn('[AppCheck] Initialisation failed; continuing without App Check:', err);
    }
  }
}
