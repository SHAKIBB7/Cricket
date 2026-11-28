# Android Fix Report — 2026-11-28

TAIMUR's on-device report (2026-11-28): (1) the Android app still lags — pages load slowly / don't load properly; (2) Google sign-in in the Android app doesn't work the way it does in the web app. Both fixed on branch `audit/fix-phase2-10` only — no main push, no website deploy. CACHE_VERSION bumped to **v2.2.15**.

Base: a8b9a1d (== v2.2.14). Three parallel workstreams, merged cleanly (zero conflicts), then gated as one tree.

---

## 1. Lag fix A — Phase 1.5 native route interceptor (kills the double page-load)

**Cause (confirmed):** every navigation to a dynamic route (score, summary, center, live, tournament detail, player profile) loaded **two full documents**: Capacitor's local server 404s on the real-id URL → `server.errorPath` loads 404.html → its JS redirector `location.replace()`s to the `_` placeholder shell. Two full page loads, two JS bundle parses, per tap.

**Fix:** new `ShellWebViewClient.java` (app package) extends Capacitor's `BridgeWebViewClient` and overrides only `shouldInterceptRequest`:
- Main-frame GET requests on the app origin (https://localhost) whose path matches one of the 6 dynamic patterns with a real segment get the placeholder shell's `index.html` **served at the real URL** — one load, and `useShellRouteParam`'s existing pathname fallback recovers the real id.
- Non-main-frame RSC payload requests (`<path>/index.txt`, the shape the Next router fetches for soft navigations and prefetches) are likewise mapped to the placeholder's `index.txt`.
- Everything else delegates to `super` (Capacitor's own asset serving, errorPath handling, listeners). The whole override is wrapped in try/catch(Throwable) → any failure falls back to Capacitor's behaviour, i.e. today's 404-redirector path, which is unchanged and remains the fallback.
- Installed in `MainActivity.onCreate` via `bridge.setWebViewClient(...)`. Verified against the Capacitor 6.2.3 sources that nothing re-sets the client after `onCreate` (only `Bridge.loadWebView()` and the setter itself call `setWebViewClient`). The insets listener (bottom-nav overlap fix) is byte-for-byte untouched.
- Pattern table mirrors `src/lib/shellRoutes.ts` `DYNAMIC_ROUTE_PATTERNS` exactly; a drift guard in the probe parses both tables and compares them (PASS).

**Verification** (`~/workspace/rigs/shell-probe-intercept.cjs`, server emulates the Java mapping against the real exported `out/`): **37/37 PASS** — for each of the 6 routes: exactly 1 document load, 0 serves of 404.html, final URL = the real path, seeded record renders (id recovered), 0 page errors. Regression mode (interceptor off): the old 404-redirector path still works (2 loads, lands on the placeholder, renders). The Java compiles clean against signature stubs (no Android SDK in this VM; the Actions build is the real compile).

**P-F7 (MainActivity insets listener)** — assessed, not rewritten: it returns CONSUMED and occupies the single listener slot, so a future second listener would silently replace it; noted for the record.

## 2. Lag fix B — SyncEngine lazy-load (ranked-list #1)

**Cause (confirmed):** `SyncEngine.ts` statically imports the Firebase + Supabase modules, and the three repositories + profile page + conflicts section + OfflineSetupService statically imported SyncEngine — so the ~245 kB Firebase/Supabase/SyncEngine graph sat in the First Load JS of every heavy route, parsed eagerly on every cold start, in the app and on the web.

**Fix:** new `src/infrastructure/sync/loadSyncEngine.ts` — a promise-cached dynamic `import('./SyncEngine')` accessor (a rejected load clears the cache so a later call can retry). All static value imports converted:
- `MatchRepository`, `GroundRepository`, `FeatureHubRepository`: `await loadSyncEngine()` immediately before each post-write queue call — after the Dexie write, preserving queue-after-write order and the `recordQueueFailure` follow-up exactly (13 call sites).
- `src/app/profile/page.tsx`: type-only import; subscribe/prune/retry load the engine in effect/handler contexts. Adjacent one-liner: `getFirebaseConfigDiagnostics` now comes from the SDK-free `firebase-config` module instead of `firebase` (identical function; the old path dragged the Firebase SDK into /profile).
- `SyncConflictsSection`: type-only imports; engine loaded in effect/callback/handler.
- `OfflineSetupService`: fire-and-forget `loadSyncEngine().then(e => e.syncNow())` — same semantics.
- Sync auto-start was already dynamic (SyncContext's mount effect) and is unchanged. SyncEngine internals untouched.

**Measured** (`next build` First Load JS, before → after):

| Route | Before | After | Δ |
|---|---|---|---|
| /matches/score/[matchId] | 534 kB | 468 kB | −66 kB |
| /matches/summary/[matchId] | 515 kB | 270 kB | **−245 kB** |
| /matches/center/[matchId] | 522 kB | 277 kB | **−245 kB** |
| /profile | 512 kB | 446 kB | −66 kB |
| /grounds | 475 kB | 230 kB | **−245 kB** |
| /matches/history | 471 kB | 226 kB | **−245 kB** |
| /tournaments/[id] | 497 kB | 252 kB | **−245 kB** |
| /matches/opening-players | 511 kB | 266 kB | −245 kB |
| Shared by all | 89 kB | 89 kB | 0 |

Verified on the merged tree: the SyncEngine chunk (identified by its own code) appears in **no** page's eager list in `.next/app-build-manifest.json` — it is purely async now. (Merged-tree route weights: score 472, profile 450 — the sign-in workstream adds ~4 kB there.)

**Residual eager Firebase (documented follow-ups, outside this fix's site list):** score still statically imports `LivePublishService` (→ Firestore) and profile `UserProfileService` (→ firebase/firestore) — that is why those two routes shed 66 kB instead of 245 kB. Lazy-loading those two services is the natural next step (~179 kB more on those routes).

**Behaviour note (by design):** if the SyncEngine chunk itself fails to load on a first-ever offline visit, a repository write now completes locally (record stays PENDING in Dexie — the honest state) but the queue call is skipped for that write; SyncContext's own load retries on later mounts and drains the outbox. Previously the engine was always resident, so this trade-off did not exist.

## 3. Google sign-in — native path implemented; one owner step remains

**Cause (confirmed):** Google blocks OAuth inside embedded WebViews. The web popup can't run in the wrapper, and the P-1 redirect fallback does not complete properly inside the app — exactly TAIMUR's report.

**Fix:** `@capacitor-firebase/authentication@6.3.1` (the Capacitor 6 line; installed with `--legacy-peer-deps` because its optional firebase peer range predates the app's firebase 13 — the peer only concerns the plugin's web implementation, which is never used).
- New `src/infrastructure/auth/nativeGoogleSignIn.ts`: on native wrapper only, dynamically imports the plugin, calls `signInWithGoogle({ skipNativeAuth: true })` (native account picker only — the web Firebase Auth remains the single session owner), then bridges the returned ID token into the existing session via `GoogleAuthProvider.credential(idToken)` + `signInWithCredential(auth, …)` from the existing `firebase.ts`. AuthContext behaviour unchanged.
- `FirebaseAuthService.signInWithGoogle()` wrapper branch: native path first; success → the existing shared post-sign-in tail; user cancel → silent cancelled result; any error → the existing user-facing error message; **no fallthrough to the redirect flow on native error**. The P-1 redirect survives only for a non-Capacitor embedded WebView (no bridge). Web popup flow untouched.
- `capacitor.config.ts`: `FirebaseAuthentication: { skipNativeAuth: true, providers: ['google.com'] }`.
- `android/variables.gradle`: `rgcfaIncludeGoogle = true` — the plugin ships play-services-auth as compileOnly by default; without this flag Google sign-in would fail at runtime even after google-services.json lands.
- `src/lib/platform.ts`: added the `isNativeWrapper()` alias (PlatformContext already exposed the same signals under that name; the standalone helper only had `isEmbeddedWebView()`).
- Every native failure mode (plugin absent, native FirebaseApp not yet configured, cancel) resolves to a typed result — never a throw into the sign-in UI.
- Tests: 10 new (native success bridge, web never imports the plugin, failure/cancel typed, wiring). Full suite below.

**Build expectation (verified from the plugin's own `android/build.gradle`):** the Actions Android build succeeds WITHOUT google-services.json — the plugin does not apply the google-services plugin and has no hard dependency on its generated resources (it ships a placeholder `default_web_client_id` that the real file later overrides). No fake google-services.json was created; the google-services Gradle plugin was not applied anywhere.

**Owner step (the only remaining blocker for sign-in actually working in the app)** — full doc: `ANDROID_GOOGLE_SIGNIN_OWNER_STEPS.md`. TAIMUR, in the Firebase Console for project **cricket-proo**, logged in as himself:
1. Project settings → Your apps → Android app with package `com.shakibb7.cricscorerpro` (register it first if it isn't there).
2. Add the SHA-1 fingerprint of the signing cert used by the Actions builds (the debug cert): **SHA-1 `a2:9e:c4:38:a2:53:c1:54:a9:15:9e:bc:3c:cb:fe:48:50:53:42:20`** (SHA-256, if asked: `0a:1c:47:64:96:3b:2e:b9:23:2c:2a:5d:47:83:18:c5:b5:c7:4b:b2:fe:fd:d9:3a:d6:3d:b7:d1:86:e1:5a:2c`). Fingerprints were extracted from the delivered APK's v2 signing block (no Java runtime exists in this VM for apksigner; the digests are of the signer cert DER, exactly what apksigner prints; cert subject `CN=Android Debug, O=Android, C=US`).
3. Download the resulting `google-services.json` and get it into the repo at `android/app/google-services.json` (it is a config file, not a secret credential; it is not in the repo yet).
4. Then a fresh APK build — sign-in will work in that build. Until then the app behaves exactly as today (sign-in fails safely with the standard message; nothing else is affected).

**Drive backup note:** native Firebase sign-in does **not** unblock Google Drive backup in the app — Drive uses the separate GIS token flow (`GoogleDriveService.requestAccessToken`), which needs a Drive-scoped OAuth access token that a Firebase session cannot be exchanged for. Drive in the wrapper remains as P-1 left it; fixing it needs a native Drive authorization flow (separate piece of work).

## 4. Diagnosis note — hydration probe / service worker (no code change)

During gating, the hydration probe initially failed at `/teams` with `ERR_FAILED`. Root-caused and proven to be a **test-harness artifact, not an app defect**: `scripts/build-shell.mjs` runs `next build` with `CAPACITOR_BUILD=1`, which switches `next.config.mjs` to `output: 'export'` + `trailingSlash: true` and **overwrites `.next`** — the probe's `next start` was serving the shell-flavoured build, whose 308 slash redirects interact with the SW's cached (redirected) responses. A fresh base build (a8b9a1d) served the same way does not 308 (web config), and after rebuilding the web build in the integration worktree the probe passes clean (below). Neither real target is affected: the web deployment doesn't use trailingSlash, and the Capacitor shell serves files directly with no redirects. Gate order lesson: run the hydration probe **before** `build:shell`, or rebuild the web build after it. (Theoretical residual: if the web app were ever served behind slash redirects, the SW could cache redirected responses for slash-less routes — worth knowing, not present in any current deployment.)

## 5. Gates (merged tree, all green)

- Unit: **1866/1866 passed, 172 files** (1856 base + 10 new sign-in tests)
- Typecheck: clean · Lint: 0 errors (3 pre-existing exhaustive-deps warnings, same as base)
- Web build: PASS (route table in §2)
- build:shell: PASS (out/sw.js carries CACHE_VERSION v2.2.15)
- Shell export probe (original, fallback path): **14/14**
- Shell intercept probe (new mapping): **37/37**
- Hydration probe (production build, 393 px, 9 routes): **EN — CSP 0, hydration 0, page errors 0; BN — CSP 0, hydration 0, page errors 0**

## 6. Files changed (26 paths vs v2.2.14)

Lag A: `android/app/src/main/java/com/shakibb7/cricscorerpro/ShellWebViewClient.java` (new), `MainActivity.java`.
Lag B: `src/infrastructure/sync/loadSyncEngine.ts` (new), `MatchRepository.ts`, `GroundRepository.ts`, `FeatureHubRepository.ts`, `OfflineSetupService.ts`, `src/app/profile/page.tsx`, `SyncConflictsSection.tsx`.
Sign-in: `src/infrastructure/auth/nativeGoogleSignIn.ts` (new), `FirebaseAuthService.ts`, `src/lib/platform.ts`, `capacitor.config.ts`, `android/variables.gradle`, `package.json`, `package-lock.json`, `ANDROID_GOOGLE_SIGNIN_OWNER_STEPS.md` (new), 2 test files (new).
Version: `public/sw.js`, `ServiceWorkerManager.ts`, `OfflineSetupService.ts` stamp, 4 test pins.
Plus this report and the new probe rig (`~/workspace/rigs/shell-probe-intercept.cjs`, outside the repo).
