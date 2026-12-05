# Plan — Native Android Secondary App

**Status:** Proposed (2026-12-05) · **Baseline:** web v3.5.42
**Decision:** Build the secondary (phone) device as a **native Android app in Kotlin**. iOS is out of scope. The primary (laptop) web app, the server, and the proctor dashboard stay as they are.

---

## 1. Why native (and not the PWA / a Capacitor wrapper)

| PWA limitation today | Native Android answer |
|---|---|
| Page suspended on screen lock / app switch / call → camera, socket, recording die (ghost-paired, frozen exam, re-pair patches) | **Foreground service** (`foregroundServiceType="camera"`) owns camera + socket + upload |
| Candidate can leave the app and use the phone freely | **Screen pinning / Lock Task Mode**; pin-exit, pause, and call events become flags |
| Incoming calls are invisible | `TelephonyCallback` call-state listener → flag |
| TF.js on WebGL ≈ 1 fps, noisy single frames, heuristic head pose | **MediaPipe / ML Kit** on GPU/NNAPI at 15–30 fps, real 3D head-pose matrix |
| Device-motion permission / unreliable sensors | `TYPE_ROTATION_VECTOR` sensor, no prompt |
| Install friction (`beforeinstallprompt`, standalone guard, in-app browser) | Real APK through Play (internal track / Managed Google Play) |
| Stale cached builds ("Check for updates" button) | Play-managed updates + server-side min-version check |
| Server cannot trust client signals (RECOMMENDATIONS AC-1) | **Play Integrity** token verified by the server at `session:join` |
| Lost chunks on flaky networks | **WorkManager** resumable uploads |

A Capacitor wrapper fixes the lifecycle items but keeps the camera in the WebView and detection on TF.js. With iOS out of scope there is no code-sharing win to justify that compromise.

---

## 2. Scope

**In:** everything the secondary does today — QR pairing, 360° room scan, face check, live monitoring + WebRTC stream to the primary, recording upload, re-pair, flags/alerts — plus the new lockdown and integrity features.

**Out:** iOS, the primary laptop app, proctor dashboard UI (only new flag types surface there), host-app concerns listed in `docs/RECOMMENDATIONS.md` §C.

**Wire compatibility:** the app speaks the **existing** Socket.IO protocol (`packages/shared/src/events.ts` + `types.ts`). The server only gains additive changes (new flag types, integrity check, min-version check). The PWA keeps working during the transition.

---

## 3. Tech stack

| Concern | Choice |
|---|---|
| Language / UI | Kotlin, Jetpack Compose, single-activity, MVVM + `StateFlow` |
| Min / target SDK | minSdk 26 (Android 8), targetSdk latest |
| Camera | CameraX (`Preview` + `ImageAnalysis` + `VideoCapture`) |
| QR | ML Kit Barcode Scanning |
| Person / phone / screen detection | MediaPipe Object Detector (EfficientDet-Lite0/2, COCO labels — same classes as today) |
| Face presence + head pose | MediaPipe Face Landmarker (facial transformation matrix → yaw/pitch/roll) |
| WebRTC | `io.getstream:stream-webrtc-android` (libwebrtc) |
| Signalling | `io.socket:socket.io-client` (Java) |
| Background work | Foreground service (camera type) + WorkManager for uploads |
| Lockdown | `startLockTask()` (screen pinning; true kiosk if device-owner via MDM) |
| Integrity | Play Integrity API (standard request) |
| DI / networking | Hilt, OkHttp |
| Build / CI | Gradle (KTS), GitHub Actions → signed AAB to Play internal track |

---

## 4. Repo layout

```
apps/android/                 # new Gradle project
  app/src/main/java/com/sify/proctor360/
    pairing/      # QR scan, token parse, session:join, re-pair
    scan/         # 360° room scan: heading bins, scene diversity, screen tracker
    monitor/      # face check + exam monitoring, presence/multi-person streaks
    rtc/          # PeerConnection, offer/answer/ICE over socket
    record/       # VideoCapture chunks, WorkManager upload
    lockdown/     # lock task, call listener, lifecycle → flags
    integrity/    # Play Integrity token
    service/      # ExamForegroundService (owns camera + socket)
    shared/       # Kotlin mirror of SocketEvents + payload DTOs + constants
docs/ANDROID_DETECTION_SPEC.md # single source of truth for thresholds shared by web + Android
```

The detection constants currently in `apps/web/src/lib/constants.ts` get documented in `ANDROID_DETECTION_SPEC.md` so TypeScript and Kotlin never drift. A small script (`scripts/gen-kotlin-events`) generates `shared/SocketEvents.kt` from `packages/shared/src/events.ts`.

---

## 5. Phases

Each phase ends in an installable build tested on at least two real mid-range devices. Server changes follow the existing changelog/version discipline in `changes.md`.

### Phase 0 — Foundations (week 1)
- Gradle project, Compose shell, Hilt, CI build of a debug APK.
- Kotlin `SocketEvents` + DTOs generated from `packages/shared`.
- `ANDROID_DETECTION_SPEC.md` extracted from `constants.ts`, `CORE_PRINCIPLES.md`, `ROOM_SCAN.md`, `ANGLE_VALIDATION.md`, `LOOKING_AWAY.md`.
- **Exit:** app builds in CI; events file matches shared package.

### Phase 1 — Pairing + live stream (weeks 2–3)
- ML Kit QR scan → `sid` / `tok` → `session:join` → `session:paired`.
- `ExamForegroundService` owning CameraX + socket.
- WebRTC answerer: `rtc:offer` / `rtc:answer` / `rtc:ice`, front camera to primary.
- Re-pair flow with reasons; reconnection with backoff.
- **Exit:** primary laptop (unchanged) pairs and shows the native phone stream; survives screen-off for 10 min.

### Phase 2 — 360° room scan (weeks 3–4)
- Rear camera + `TYPE_ROTATION_VECTOR`; port v3.5.40 rules: 10° heading-bin coverage (≥ 270°), scene-diversity signatures, laptop-must-be-seen, cross-time screen tracker.
- On-device object detection (person / cell phone / laptop / tv); evidence frames attached.
- Scan blob upload via HTTP POST (same route as v3.5.4) through WorkManager.
- **Exit:** `session:scanOk` / `session:scanIssues` produced end-to-end; wiggle / ceiling-sweep / static scans all rejected.

### Phase 3 — Face check + exam monitoring (weeks 5–6)
- Secondary role per `CORE_PRINCIPLES.md`: **body presence**, never face-based absence; multi-person with NMS/overlap merge + 3-frame persistence; phone/device detection.
- Face Landmarker 3D pose for the dual-camera angle check (replaces the eyeRatio heuristic on the phone side).
- Recording: `VideoCapture` chunks → upload (replaces MediaRecorder `rec:chunk`).
- **Exit:** flag behaviour matches the scenario table in `CORE_PRINCIPLES.md` §4 on real devices; no false flag from a single bad frame.

### Phase 4 — Lockdown (week 7)
- `startLockTask()` when the exam starts, stop on end/terminate.
- New flags: `app_backgrounded`, `pin_exited`, `call_received` (and `call_answered`), `screen_off_attempt`.
- Shared + server: add flag types to `packages/shared`, counts/thresholds on server, labels in proctor dashboard.
- **Exit:** every escape route on test devices produces a flag visible to the proctor.

### Phase 5 — Integrity + release (weeks 8–9)
- Play Integrity token sent with `session:join`; server verifies (device + app integrity verdicts), rejects or flags failures.
- Server min-app-version check → "Update required" screen.
- Signed AAB, Play internal-testing track (or Managed Google Play for exam centres).
- QR now points to an Android App Link that opens the app (falls back to the Play listing).
- **Exit:** pilot build distributed; PWA secondary kept as fallback until pilot sign-off.

### Phase 6 — Pilot + tuning (week 10)
- Field test on a device matrix (Samsung, Xiaomi/Redmi, Vivo/Oppo, Pixel; Android 9–15) — OEM battery killers are the main risk.
- Tune thresholds via an in-app debug overlay (mirrors the web debug panel).
- 3-hour soak: memory, thermal, battery, upload completeness.

---

## 6. Server changes (additive only)

| Change | File(s) |
|---|---|
| New flag types (`app_backgrounded`, `pin_exited`, `call_received`, …) | `packages/shared/src/events.ts`, `types.ts`, `server/src/sockets/index.ts` |
| `clientType: 'android' \| 'pwa'` + `appVersion` on join; min-version gate | `server/src/sockets/index.ts`, `Device` model |
| Play Integrity verification (Google decode endpoint) | new `server/src/lib/integrity.ts` |
| Proctor labels for new flags | `apps/proctor/src/App.tsx` |

Worth folding in while touching these files: RECOMMENDATIONS A3 (idempotent termination), A4 (UUID check on socket scan), A5 (primary disconnect), A7 (drop the duplicate socket scan path).

---

## 7. Risks

| Risk | Mitigation |
|---|---|
| OEM battery optimisers kill the foreground service | Battery-optimisation exemption prompt during onboarding; per-OEM guidance; heartbeat flag if the service dies |
| Screen pinning can be exited by the user (only full kiosk via device-owner cannot) | Treat pin-exit as a counted violation; device-owner kiosk for managed exam centres |
| Calls still ring through pinning | Detect and flag; the candidate is told up front to enable Do Not Disturb |
| Detection rules diverge between web and Android | `ANDROID_DETECTION_SPEC.md` + shared test vectors (same synthetic cases run in both suites) |
| Thermal throttling during long exams | Run detection at 5 fps (enough for streaks), not full frame rate; monitor in the soak |
| Play review for camera/foreground-service use | Declare the camera foreground-service type with justification; internal track first |
| Team Android skills | One experienced Kotlin developer; Phase 0–1 as the ramp-up |

---

## 8. Effort

About **8–10 weeks** for one experienced Android developer to reach parity plus lockdown and integrity, plus about 1 week of server/shared work. This is an estimate, not sized against the codebase.

## 9. Definition of done

- Native app pairs with the unchanged primary, completes scan → face check → exam → end.
- Survives screen-off, app-switch attempts, and calls without losing the stream; each attempt is flagged.
- Room scan rejects static, wiggle, and ceiling-sweep scans on real devices.
- Server verifies Play Integrity and enforces the minimum app version.
- Detection spec doc, changelog entries, and a pilot device-matrix report are in the repo.
