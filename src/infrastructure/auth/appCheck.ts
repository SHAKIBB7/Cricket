/**
 * Firebase App Check — International Standard Programme, Phase 0.1
 * (client half).
 *
 * ⚠️ 2026-12-07 STALL POST-MORTEM — why this module is now gated on
 * ENFORCEMENT, not merely on the site key: registering the
 * reCAPTCHA Enterprise provider makes @firebase/firestore await an
 * App Check token before EVERY RPC (Promise.all([auth, appCheck])
 * in the SDK's Datastore, with NO token-acquisition timeout). The
 * provider's token flow in @firebase/app-check 0.13.x awaits an
 * `initialized` deferred that resolves only through the reCAPTCHA
 * script's onload → grecaptcha.ready() chain; the loader sets no
 * onerror and no timeout, so wherever enterprise.js cannot
 * complete (iOS standalone-PWA webview, restricted profiles) the
 * token promise NEVER settles and NEVER rejects — and every
 * Firestore read/write from the SDK hangs silently forever. That
 * is exactly what production did from v2.2.30 (Dec 4) until this
 * fix: sync outbox frozen mid-drain, live publish dead, live watch
 * dead, zero errors surfaced, while REST/console reads (no SDK)
 * kept working. "Monitor mode" registration is therefore NOT
 * harmless. App Check is initialised ONLY when enforcement is
 * explicitly being switched on (NEXT_PUBLIC_APPCHECK_ENFORCE=
 * 'true'), and before that day the token wait must ALSO be made
 * bounded — see WRITE_STALL_AUDIT_2026-12-07.md.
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

/**
 * Whether App Check ENFORCEMENT is being switched on for this
 * build. Registration happens only then — see the post-mortem in
 * the header: in monitor mode the provider registration alone is
 * enough to hang every Firestore RPC behind a token promise that
 * may never settle.
 */
export function isAppCheckEnforcementEnabled(): boolean {
  return process.env.NEXT_PUBLIC_APPCHECK_ENFORCE === 'true';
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

  // 2026-12-07 stall fix: never register the provider while
  // enforcement is off. Registration alone gates every Firestore
  // RPC on a token promise that can hang forever (header has the
  // full story); monitor-mode observation is not worth a frozen
  // sync engine.
  if (!isAppCheckEnforcementEnabled()) return;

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
