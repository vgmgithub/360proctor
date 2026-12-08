# Sify 360° Proctor — Android secondary app

Native Kotlin app that replaces the PWA on the candidate's phone. Plan and phases: [`/plan.md`](../../plan.md). Detection rules shared with the web app: [`/docs/ANDROID_DETECTION_SPEC.md`](../../docs/ANDROID_DETECTION_SPEC.md).

**Current phase:** 5 — lockdown + Play Integrity. Full flow: QR pair → 360° room scan → face check → exam monitoring (screen pinned, call + bg detection, integrity verified on join).

## Open and run
1. Install Android Studio (bundles JDK 17 and the Android SDK).
2. File → Open → `apps/android`. Android Studio offers to create the Gradle wrapper — accept, then commit `gradlew`, `gradlew.bat` and `gradle/wrapper/`.
3. **Download the MediaPipe Face Landmarker model** (required for face check and exam monitoring):
   ```
   # ~6 MB — download from MediaPipe Model Card
   curl -L https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task \
     -o app/src/main/assets/face_landmarker.task
   ```
   The file must be at `app/src/main/assets/face_landmarker.task`. It is listed in `.gitignore` (binary, not committed).
4. Run the `app` configuration on an emulator or a phone.

## WiFi debug install (no USB cable)

1. On the phone: **Settings → Developer options → Wireless debugging → Enable**.
2. Tap **"Pair device with pairing code"** — note the IP address, port, and 6-digit code.
3. On this PC in a terminal:
   ```powershell
   # Set path to adb
   $adb = "C:\Users\gopkr\AppData\Local\Android\Sdk\platform-tools\adb.exe"
   # Pair once (replace with your phone's values)
   & $adb pair 192.168.1.X:PAIR_PORT  # enter the 6-digit code when prompted
   # Connect
   & $adb connect 192.168.1.X:DEBUG_PORT
   # Install
   & $adb install -r "D:\Business\360\apps\android\app\build\outputs\apk\debug\app-debug.apk"
   ```
4. After install, the app appears as **"Sify 360 Proctor"** on the home screen.

Debug builds talk to `http://10.0.2.2:4000` (your PC's `npm run dev:server`, seen from the emulator). Release builds use `https://saasdemo.sifyitest.com/360poc`. Change these in `app/build.gradle.kts`.

## Socket event names
`shared/SocketEvents.kt` is **generated** from `packages/shared/src/events.ts`:

```
node scripts/gen-kotlin-events.mjs
```

CI fails if it is stale. Payload classes in `shared/Payloads.kt` are hand-written mirrors of `packages/shared/src/types.ts` — update them in the same commit as `types.ts`.

## CI
`.github/workflows/android.yml` checks the events are in sync, builds a debug APK, runs unit tests, and uploads the APK as a build artifact.
