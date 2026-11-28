# Bug Hunt 3 — Fix Report — 2026-11-28

**Scope:** all 23 verified findings of Bug Hunt 3 (HIGH 4 · MED 10 · LOW 9), fixed on branch `audit/fix-phase2-10` only. No main push, no website deploy. The 14 appendix suspects were out of scope (document-only).
**Base:** v2.2.15 tree (`8ad26ca`). **Release stamp:** CACHE_VERSION **v2.2.16**.
**Method:** three parallel fixers with disjoint file ownership (correctness / data & sync / platform), each landing regression pins; coordinator integrated (clean cherry-picks, zero conflicts) and ran the full gate set on the integrated tree.

## Result: 23/23 fixed

Two findings were fixed by a root-cause route that deviates from the hunt's literal prescription — both documented below (C3-2, D3-10). No finding was skipped.

---

## HIGH

### D3-1 — Lazy-load failure can no longer lose a queue operation or fake a failed save
New never-throws helper `src/infrastructure/sync/queueMutationSafely.ts`: it loads SyncEngine and queues as before (a `false` still routes into `recordQueueFailure`); if the chunk itself fails to load, it writes the **same** `sync_queue_error` app_metadata record directly (the engine that owns `recordQueueFailure` is what failed to load) and returns `false` instead of throwing. All 13 sites in Match/Ground/FeatureHub repositories call it — committed Dexie writes never look failed, bulk loops can't abort mid-way, and `deleteMatch` always reaches the D-H3 live unpublish (no more deleted-match resurrection). **Pin:** 5 tests fail on old code (chunk-reject forced), all pass on new; 2 further tests pin the preserved engine-loads behaviour both ways.

### P3-1 — Stored redirect-path can no longer outrank the real URL
`useShellRouteParam.ts`: the current pathname is authoritative whenever it carries a real segment; the stored `csp:redirect-path` is consulted only when the pathname segment is the `_` placeholder, and is consumed (removed) either way so a stale key can't leak forward. **Pin (mandatory, both ways demonstrated):** stored=A + pathname=B resolves **B** — exactly that test failed on the old code, 7/7 pass on new (`use-shell-route-param.test.tsx`).

### C3-1 — Retired Hurt ball edits preserve the retirement
(a) `EventSourcedMatchEngine.editHistoricalBall` carries `isRetiredHurt: true` + `dismissalType: 'Retired Hurt'` from the stored ball into the replayed input, so the C-M6 conversion re-fires and the stored ball keeps the flag; an explicit edit into a genuine dismissal still converts (guard pin passes both ways, by design). (b) `HistoricalBallEditModal` tracks the retired-hurt state and re-sends flag + type on save unless the user turned it into a wicket. **Pin:** after a modal-shaped edit, S2 stays "(Retire Hurt)" with his runs, Batter 3 keeps his 3, replay identical.

### C3-2 — DLS double-parse removed *(deviation, documented)*
`parseOversBalls` cannot be made idempotent for the 3-ball fraction: decimal 10.5 (3 balls) and notation 10.5 (5 balls) are indistinguishable, and an existing test pins notation semantics (5.5 → 5.8333). The fix kills the double-parse instead: a new private `getResourcePercentageDecimal` does the table lookup on already-decimal overs, and every `calculate()` site holding a parsed value or a difference of parsed values (innings-1 termination, both interruption loops, team-2 mid-innings, curtailed-before-start, par-score lookup) uses it. **Verified scenario now:** innings 1 terminated at 10.3 ov / 2 wkts / 100 runs → R1 = 27.20, **target 141** (was 143); par for a chase stopped at 10.3 ov / 2 wkts is **48** (was 46), and `concludeMatchWithDls` flips accordingly (47/2 → defending side wins by 1 run DLS).

## MED

- **C3-3 —** `startSecondInnings` takes a snapshot before mutating (L1 pattern) and `INNINGS_STARTED` is actionable in undo, so undo at the break restores the *completed* first innings and prunes the event; rebuild-from-log matches live state. Chase-mode founding `INNINGS_STARTED` events are exempt (no snapshot exists; the check skips `isChaseMode` payloads).
- **C3-4 —** `careerStats.aggregateCareers` skips `advancedSettings.isSuperOver` records — the identical check used by standings/NRR/leaderboards — covering batting, bowling, fielding, appearances and MoM.
- **D3-2 —** `StorageManagerService.parseBackup` builds conflict-id sets for teams/tournaments/grounds (same `_local_conflict_`/`CONFLICT` predicate as matches) and drops branches of all types; Drive `restoreToIndexedDb` filters branches of all types plus branch matches' events.
- **D3-3 —** The cross-account ownership check on both restore paths now iterates matches + teams + tournaments + grounds.
- **D3-4 —** `LivePublishService.flushLiveMatch` registers its run in an in-flight promise map; `unpublishLiveMatch` drops pending state, then awaits any in-flight flush before its `deleteDoc` — the delete is always the last write. (Unit-level with mocked Firestore, same evidentiary level as the hunt.)
- **D3-5 —** New `cancelPendingDelete()`; `publishLiveMatch` cancels the match's armed +30 min self-delete before draining the delete queue, so a resumed broadcast (Super Over) no longer loses its live doc mid-match.
- **D3-6 —** `saveGround`'s linked-match loop routes through `MatchRepository.updateMatchVenue` (re-read + queued path, the C3 pattern) instead of raw `db.matches.put` — venue renames sync, and no stale whole-record write-back can clobber a concurrent scoring write.
- **P3-2 —** Verified against the installed plugin sources (`createErrorCode()` returns `null` for `ApiException`; rejection carries message only). `looksCancelled` now also detects `12501` embedded in the message and the symbolic `SIGN_IN_CANCELLED` form; the repo test mocks the real shape (Error with message `'12501: '`, no code) instead of the never-emitted `code:'12501'`, plus a DEVELOPER_ERROR (10) non-cancel guard.
- **P3-3 —** `platform.ts:isNativeWrapper()` no longer aliases `isEmbeddedWebView()`; it uses Capacitor's own detection (native bridge injects `isNativePlatform = () => true`; web runtime reports `false`; generic WebViews have no Capacitor global; a bare bridge-injected global counts as native, a Cordova global does not). Generic in-app browsers get the P-1 redirect fallback again; the true shell stays native; detection stays out of first render (hydration-safe). `isEmbeddedWebView()` and PlatformContext untouched.
- **P3-4 —** The native branch of `FirebaseAuthService.signInWithGoogle()` wraps `completeGoogleSignIn` in try/catch → `formatAuthError`, identical to the redirect branch.

## LOW

- **C3-5 —** `penaltyEventViews` ball part is now the position of the most recent legal ball within its over (`((legalSoFar - 1) % 6) + 1`), so an over-boundary penalty is stamped `0.6`/`1.6` in the live feed.
- **D3-7 —** Root-cause choice: `sanitizeGroundRecord` is now **pure on read** (no write, no `updatedAt` bump). Persisting heals moved to the explicit path — `healAllExistingGrounds` stores healed grounds as PENDING + queues `UPSERT_GROUND`; `getGroundStats`' match-venue heal routes through `updateMatchVenue`.
- **D3-8 —** Profile page subscription extracted to `attemptSyncSubscribe()`; a failed chunk load sets a flag and the existing `online` handler retries it (the loader cache clears on rejection, so the retry can succeed).
- **D3-9 —** SyncConflictsSection Resolve failure now surfaces an error toast via `onNotify` and disarms the dialog; an initial-load failure renders a distinct retry card (`sync-conflicts-load-error`) instead of masquerading as "no conflicts".
- **D3-10 —** Clear Database: live unpublish first, then **one Dexie transaction** over all 7 tables + app_metadata with `sync_queue` cleared **first** inside it; the `csp_db_cleared_at` tombstone is stamped only **after** the transaction commits. *(Deviation, documented: this deliberately reverses the old D-9 "stamp before wipe" source pin — the old ordering was itself part of the defect; the pin in `bughunt-data-fixes.test.ts` was updated to assert the new contract, with an explanatory comment.)*
- **P3-5 —** New in-repo test `shell-webview-client-drift.test.ts` parses the Java route tables (`PATTERN_PREFIXES` / `PATTERN_SEGMENT_INDICES` / `PATTERN_PLACEHOLDER_ASSETS` / `PATTERN_PLACEHOLDER_TXT_ASSETS`) and asserts exact parity with `DYNAMIC_ROUTE_PATTERNS`; drift both-ways verified by mutation.
- **P3-6 —** Interceptor synthetic responses now set status `200 "OK"` plus `Cache-Control: no-store` (the load-bearing header — a placeholder shell must never be cached under a real record URL) and `Content-Type`. Content-Length deliberately not set (stream length unknown); the mid-stream-failure residual is documented in a code comment (cannot be fixed from `shouldInterceptRequest`). Catch-all fall-through untouched. Kotlin — code-proof + source-parsing pins only; rides the APK build's on-device check.
- **P3-7 —** Non-main-frame `.txt` stripping is gated on a positive flight-header check (`RSC` / `Next-Router-State-Tree` / `Next-Router-Prefetch` / `Next-Url`), so a plain `fetch()` of a real `.txt` asset under a dynamic prefix is no longer intercepted. Sub-frame document loads deliberately still fall through to Capacitor (no iframes exist under these prefixes today); residual documented in the Java comment.
- **P3-8 —** `not-found.tsx` comment now says "six dynamic patterns"; the sibling stale "five" test title in `shell-routes.test.ts` corrected too.

## Regression pins

58 new tests (1924 total vs 1866 baseline): correctness 9 (`bug-hunt-3-correctness.test.ts`), data 23 (`bughunt3-data-fixes`, `bughunt3-live-fixes`, `bughunt3-ground-fixes`, `bughunt3-ui-fixes`), platform 26 (`use-shell-route-param.test.tsx`, `platform-native-wrapper.test.ts`, `shell-webview-client-drift.test.ts` + extended native-sign-in suites). Both-ways proof (fail on pre-fix source, pass on fixed) was demonstrated per-fixer for every finding's pin, except a small number of labelled guard/positive-control tests that pass both ways by design (C3-1 dismissal-conversion guard, D3-1 engine-loads paths, D3-3 same-uid control).

## Gates (integrated tree)

| Gate | Result |
|---|---|
| Unit tests | **1924/1924 passed** (180 files; baseline 1866 + 58 new) |
| Typecheck (`tsc --noEmit`) | clean |
| Lint | 0 errors (warnings only, as baseline) |
| Web build (`next build`) | PASS |
| Shell export (`build:shell`) | PASS |
| Shell probe | **14/14** |
| Intercept probe | **37/37** |
| Hydration probe (production build, EN + BN × 9 routes) | **0 CSP · 0 hydration · 0 page errors** |
| CACHE_VERSION | **v2.2.16** — sw.js + ServiceWorkerManager fallbacks + OfflineSetupService stamp + all test pins consistent |

## Suspect P-S1 — still open (unchanged by this programme)

The committed `google-services.json` contains only a `client_type: 3` (web) OAuth client, no `client_type: 1` Android client. Nothing in this fix programme touches it: the re-download is TAIMUR-side (the file must be re-downloaded from the Firebase Console now that the delivered build's SHA-1 is registered) and has **not** happened yet. Native sign-in therefore remains unproven on-device; a re-downloaded json + rebuild is still required before claiming it works.

## Commits (local, `af-integration-2026-11-28`)

- `08ee599` fix(bug-hunt-3): correctness findings C3-1..C3-5
- `4e24c70` fix(data/sync): Bug Hunt 3 D3-1..D3-10
- `d7633ed` fix(platform): Bug Hunt 3 platform findings P3-1..P3-8
- `6e16713` release: CACHE_VERSION v2.2.16
- (this report)
