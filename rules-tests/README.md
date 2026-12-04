# Firestore Rules Tests

Automated tests for `../firestore.rules` (the production rules), built
on [`@firebase/rules-unit-testing`](https://firebase.google.com/docs/rules/unit-tests).
They verify the owner-scope contract: users can only touch their own
documents, public matches are world-readable while private ones are
not, invalid document shapes are rejected, and everything else falls
through to the default deny.

## Why this lives outside `src/`

These tests need the Firestore **emulator** (and a JRE) — they cannot
run inside the app's normal vitest suite or in the sandboxed build
environment. They are meant for CI or a developer machine.

## Prerequisites

- Node 22+ and the repo's dependencies installed (`npm install` at the
  repo root — `@firebase/rules-unit-testing` is a devDependency).
- Java 21 for the Firestore emulator (firebase-tools 15 refuses older).
- Firebase CLI: `npm i -g firebase-tools` (or use `npx firebase-tools`).

## Run

From the repo root:

```bash
npx firebase-tools emulators:exec --only firestore --project demo-cric-scorer-pro \
  --config firebase.emulator.json \
  "npx vitest run --config rules-tests/vitest.config.ts"
```

(The main `vitest.config.ts` explicitly excludes `rules-tests/**`, so
the app suite never tries to run these without an emulator.)

Notes:

- The emulator config is `firebase.emulator.json` at the REPO ROOT.
  firebase-tools 15 refuses a rules path outside the config's project
  directory, so the older `rules-tests/firebase.json` (which pointed at
  `../firestore.rules`) no longer works — do not resurrect it.
- The test file loads the real rules from `../firestore.rules` and
  points the test environment at `127.0.0.1:8080`, matching the
  emulator block in `firebase.emulator.json`.
- Fixtures use ISO-string `createdAt`/`updatedAt` on purpose: that is
  what the app client actually writes (the rules validators require
  strings). Do not "fix" them back to `serverTimestamp()` — that
  mismatch is why this suite failed its first-ever run in Dec 2026.
- First verified run: 2026-12-04, 19/19 passing (firebase-tools 15,
  emulator v1.22, JDK 21). That run also caught two latent production
  rules bugs (missing-key access on `photoURL` and on the auth token's
  `email` claim) — both fixed in `firestore.rules` the same day.
- `demo-cric-scorer-pro` is a demo project id — the emulator never
  talks to production.
- Expected result: all suites pass (users, matches, teams/tournaments,
  default deny).

## CI

`.github/workflows/ci.yml` carries a `rules-tests` job (Java 21 +
firebase-tools 15) that runs the command above on every push/PR. No
secrets are required: the emulator is fully local and the demo project
id is not a real Firebase project.
