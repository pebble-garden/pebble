# Building the Android app

The Android app is the mobile web bundle (`frontend/vite.mobile.config.ts`) inside a Capacitor
shell (`frontend/android/`). No script wraps the build: it is the three steps below, run from the
repository root inside the Nix shell (`direnv exec . …`), plus a JDK 21 and an Android SDK with
platform 36 for Gradle (`JAVA_HOME`, `ANDROID_HOME`). Neither comes from the flake.

## Flavours

`frontend/android/app/build.gradle` builds two flavours from the same code:

| Flavour | Application id | Name | Google sign-in returns to |
|---|---|---|---|
| `production` (default) | `garden.pebble.android` | Pebble | `garden.pebble.android://google` |
| `sandbox` | `garden.pebble.android.dev` | Pebble Dev | `garden.pebble.android.dev://google` |

They install side by side. The manifest registers the application id as the app's URL scheme, so
each build receives only its own Google sign-ins. Which API an APK talks to is decided when the
web bundle is built, not by the flavour.

## Steps

1. **Build the web bundle** for the API the app will use. The mobile config reads no `.env`, so
   every value is passed on the command line:

   ```sh
   VITE_API_BASE_URL=https://pebble.example pnpm --filter @pebble/frontend build:mobile
   ```

   `VITE_API_BASE_URL` is the origin of the API, which is also the web app's origin. Optional:
   `VITE_MAP_STYLE_URL` (the area picker's map style).

2. **Copy it into the Android project:**

   ```sh
   pnpm --filter @pebble/frontend exec cap sync android
   ```

   Set `CAP_CLEARTEXT=1` for this step only when the APK must reach a plain-HTTP API, such as
   one on the emulator's host at `http://10.0.2.2:3001`. Never for a release.

3. **Run Gradle** in `frontend/android`:

   ```sh
   ./gradlew assembleSandboxDebug          # or assembleProductionDebug
   ```

   A release needs its version and the signing key in the environment, and Gradle refuses a
   release task without all of them:

   ```sh
   PEBBLE_VERSION_CODE=2 PEBBLE_VERSION_NAME=1.1.0 \
   PEBBLE_KEYSTORE_PATH=… PEBBLE_KEYSTORE_PASSWORD=… PEBBLE_KEY_ALIAS=… PEBBLE_KEY_PASSWORD=… \
   ./gradlew assembleProductionRelease bundleProductionRelease
   ```

   The APK and the AAB land in `frontend/android/app/build/outputs/`. Release builds are not
   debuggable.

Increase `PEBBLE_VERSION_CODE` for every published update; never overwrite a delivered release.

## What the API must allow

- `CORS_ORIGINS` includes `https://localhost`, the WebView's origin.
- Google sign-in in the app uses the API's web OAuth client: no Android client is needed in the
  Google console. The browser starts the flow at `VITE_API_BASE_URL` and Google returns to
  `<APP_URL>/api/auth/callback/google`, so both must be the same origin.

## Push and Firebase

`frontend/android/app/google-services.json` holds the Firebase clients for both application ids.
Gradle applies the Google services plugin because the file exists, and push registration
(`@capacitor/push-notifications`) needs it. The API sends with the service account in
`FCM_SERVICE_ACCOUNT_JSON`, which must belong to the same Firebase project. Both come from
`infra/` (OpenTofu); [infra/README.md](../infra/README.md) says how to write them out.

## Signing key

The first direct-download APK used package `garden.pebble.android`. Keep its signing identity for
every later update: an APK signed with another key cannot update an installed one, and the
only way out is an uninstall that loses the app's local data. Do not create a new key per build.
Play submission is a separate decision: choose Play App Signing import or enrollment so that
direct-download and Play-installed signing stay continuous on purpose.

Keep the keystore and its passwords in the ignored `.android-signing/`, and back them up together
to an encrypted, access-controlled offline or password-manager location. Never put them in a
GitHub release, an issue, the repository, an APK folder or a chat. Losing the key can make
existing installations impossible to update.

System Android backup is disabled (`android:allowBackup="false"`) so the app's session token is
not copied off the device.
