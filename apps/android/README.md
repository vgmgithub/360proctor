# Sify 360° Proctor — Android secondary app

Native Kotlin app that replaces the PWA on the candidate's phone. Plan and phases: [`/plan.md`](../../plan.md). Detection rules shared with the web app: [`/docs/ANDROID_DETECTION_SPEC.md`](../../docs/ANDROID_DETECTION_SPEC.md).

**Current phase:** 0 — foundations (build, DI, wire contract). No camera or pairing yet.

## Open and run
1. Install Android Studio (bundles JDK 17 and the Android SDK).
2. File → Open → `apps/android`. Android Studio offers to create the Gradle wrapper — accept, then commit `gradlew`, `gradlew.bat` and `gradle/wrapper/`.
3. Run the `app` configuration on an emulator or a phone.

Debug builds talk to `http://10.0.2.2:4000` (your PC's `npm run dev:server`, seen from the emulator). Release builds use `https://saasdemo.sifyitest.com/360poc`. Change these in `app/build.gradle.kts`.

## Socket event names
`shared/SocketEvents.kt` is **generated** from `packages/shared/src/events.ts`:

```
node scripts/gen-kotlin-events.mjs
```

CI fails if it is stale. Payload classes in `shared/Payloads.kt` are hand-written mirrors of `packages/shared/src/types.ts` — update them in the same commit as `types.ts`.

## CI
`.github/workflows/android.yml` checks the events are in sync, builds a debug APK, runs unit tests, and uploads the APK as a build artifact.
