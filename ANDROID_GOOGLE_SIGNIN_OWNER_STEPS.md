# Android Google Sign-In — Owner Steps (TAIMUR)

Native Google sign-in for the Android app is implemented in code
(branch `af-auth-2026-11-28`): inside the app, tapping Google
sign-in now opens the native account picker and bridges the result
into the app's existing Firebase session. It cannot work until the
Firebase project knows the Android app and its signing certificate.
Only you can do the steps below — they need your Firebase Console
login.

The delivered APK is signed with the Android **debug** certificate
(the GitHub Actions release builds use it), so the fingerprints
below are the ones Firebase must trust for the current APKs.

## Signing certificate fingerprints (from the delivered APK)

- **SHA-1:** `a2:9e:c4:38:a2:53:c1:54:a9:15:9e:bc:3c:cb:fe:48:50:53:42:20`
- **SHA-256:** `0a:1c:47:64:96:3b:2e:b9:23:2c:2a:5d:47:83:18:c5:b5:c7:4b:b2:fe:fd:d9:3a:d6:3d:b7:d1:86:e1:5a:2c`

(If a real release keystore is created later for Play publishing,
its fingerprints must be added the same way — the debug ones above
will not cover store builds.)

## Steps

1. Open the [Firebase Console](https://console.firebase.google.com/)
   and select the project **cricket-proo**.
2. Go to **Project settings** (gear icon) → **General** tab →
   **Your apps**.
3. If there is no Android app with package name
   **com.shakibb7.cricscorerpro**, click **Add app → Android**,
   register it with exactly that package name, and skip the
   remaining setup steps Firebase offers (do NOT add any SDK code
   it suggests — the app already has it).
4. On the Android app's settings card, click **Add fingerprint**:
   - paste the **SHA-1** above → Save;
   - if it offers a second fingerprint slot, also add the
     **SHA-256** above → Save.
   (Some console versions ask for both SHA-1 and SHA-256; add
   whichever it asks for — both values are above.)
5. On the same card, click **Download google-services.json**.
6. Give the downloaded `google-services.json` file to JINI (or say
   where you put it). It belongs in the repo at
   **`android/app/google-services.json`**. It is a configuration
   file, not a password or secret key — but it is not in the repo
   yet, and the native sign-in stays inactive until it is there.
7. A **new APK build** is then needed (the file is baked into the
   app at build time). Ask JINI to build/deliver the fresh APK
   after the file is in place.

## What happens until then

Nothing breaks. In the current app build, Google sign-in inside
the Android app shows the standard "unexpected authentication
error" message instead of completing — the native path fails
safely and the rest of the app (including local scoring) is
unaffected. Web sign-in is unchanged.
