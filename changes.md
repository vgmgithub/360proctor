# Changelog

Reverse-chronological log of changes. Every change is snapshotted into `backups/`
**before** editing, so any version can be reverted by copying files back.

## How versioning works (no git)

1. **Before editing**, copy each file you're about to change into
   `backups/<YYYY-MM-DD>_v<N>_<slug>/`, preserving its repo-relative path
   (e.g. `backups/2026-06-05_v1_qr-in-pwa/apps/web/src/App.tsx`).
2. Make the change.
3. Add an entry below using the template.
4. **Revert** = copy the files from the backup folder back over the listed paths,
   then rebuild (`npm run build` in the affected app) and redeploy.

> Never upload `backups/` to the server. It is a local-only safety net.

### Entry template
```
## v<N> — <YYYY-MM-DD> — <short title>
- What & why: ...
- Files changed: ...
- Backup: backups/<folder>/
- Revert: copy files from backups/<folder>/ back over the listed paths, then rebuild.
```

---

## v3.5.45 — 2026-12-08 — Laptop camera uses the iTest auto-proctoring models, values and timings
- **What & why:** looking left/right/up/down was less clear than in the iTest exam engine. The PRIMARY (laptop) camera now uses iTest's auto-proctoring engine (`saas/itest/frontend/public/proctor-engine/examproctor.js`) for models, confidences and check timings. **Flag types and their termination limits are unchanged**; looking-away stays advisory (never counted).
- **Looking-away (ported 1:1, equivalence-tested against iTest's own functions):** face-api TinyFaceDetector (inputSize 224, score 0.5) + tiny 68 landmarks every 1.5 s; yaw = nose vs outer-eye-corner midpoint ÷ eye span, pitch = nose position within eyes→mouth span; 3 s calibration then a 45 s rolling-median baseline; away if |Δyaw| > 0.20 or |Δpitch| > 0.12 or MoveNet sees the head turned; face lost with one person = away unless MoveNet sees the head facing the screen; 3 reads to raise, 2 to clear; judged only with exactly one person. Facing-the-phone suppression kept.
- **New model:** MoveNet SinglePose Lightning (iTest's weights, `public/models/movenet/`, ~4.7 MB) every 1.1 s for head-turn corroboration (forward < 0.25, away > 0.33). Optional: if it fails to load, landmarks alone are used.
- **Primary object checks (iTest values):** loop 1000 → **700 ms**; person 0.55 for presence and multi-person count (was 0.65 for count); phone 0.35; extra device 0.35 (was 0.50); sustain no-face 5 → **3** reads, multi-person 3 → **2**, phone **2**, extra device **3**; re-count cooldown for a still-active flag 10 s → **30 s** (all exam-loop flags).
- **Secondary (phone) camera:** keeps its own rules; tick counts re-scaled so wall-clock timing is unchanged under the 700 ms loop (no-face 7 ticks ≈ 5 s, multi-person 3 ≈ 2 s, frozen feed 6 ≈ 4 s; face-check streak 4 ≈ 3 s).
- **Dev fix:** model URLs now use Vite's base path, so models load in local dev (they were requested from `/360poc/models/*` and got the HTML page). Production URLs unchanged.
- **Files changed:** `apps/web/src/hooks/useDetectionLoop.ts`, `apps/web/src/lib/constants.ts`, `apps/web/src/lib/detection.ts`, `apps/web/src/App.tsx` (debug panel), `apps/web/public/models/movenet/*` (new).
- **Not verified:** live behaviour with a real candidate and paired phone; MoveNet adds CPU on the laptop (iTest runs the same models). Server, proctor, Android unchanged.
- **Revert:** `git revert` this commit.

## android-0.4.0 — 2026-12-05 — Android Phase 3: face check + exam monitoring

- **What & why:** Implements Phase 3 from `plan.md`. After the room scan passes, the app switches to the front camera for the face check (angle verification + person-presence gate), then enters continuous exam monitoring with violation detection, flag emission, and alert banners.
- **Face check (`monitor/FaceCheckViewModel.kt` + `FaceCheckScreen.kt`):**
  - MediaPipe Face Landmarker (`FaceLandmarkerHelper.kt`) extracts `eyeRatio` (inter-eye span ÷ face-box width) and head-pose yaw from every front-camera frame.
  - Angle check: phone's own eyeRatio < `FRONTAL_EYE_RATIO` (0.20) = "different angle" (pass); frontal = emits eyeRatio over `session:faceAlert` so the primary can run the gap comparison. Rolling majority vote (window 5, min 3 samples, cadence 900 ms). 9 s null-verdict fallback; 25 s same-angle give-up — both unverified (honesty layer, per ANGLE_VALIDATION.md §4).
  - Person streak: 3 consecutive ticks of face-detected before "Ready" is shown.
  - Phone-moved IMU: `TYPE_ROTATION_VECTOR` heading deviation ≥ 20° during exam → resets angle check state (v3.5.41 rule — physical move voids all prior trust).
- **Exam monitoring (`monitor/ExamMonitorViewModel.kt` + `ExamMonitorScreen.kt`):**
  - 1 Hz detection tick (matches web's cadence — sustain counts mean the same thing).
  - `no_face`: face absent ≥ 5 consecutive ticks → `exam:flag no_face` (secondary body-only rule — CORE_PRINCIPLES.md §1).
  - `multi_face`: de-duplicated person count ≥ 2 for ≥ 2 consecutive ticks (IoU 0.55 + containment 0.80 merge) → `exam:flag multi_face`.
  - `mobile_detected` / `laptop_detected`: ML Kit object detection (stream mode) feeds object lists per tick.
  - Debounce: same flag + source silent for `EXAM_FLAG_DEBOUNCE_MS` (10 s); `FLAG_CLEAR_RESET_TICKS` (2) clear ticks resets debounce.
  - Frozen feed: stale frame counter ≥ 4 ticks → `session:roomPaused { active: true }`, secondary flags suppressed.
  - Receives `session:closed`, `session:lookingAway`, `session:roomPaused`, `session:faceAlert` from server.
  - Alert banners per active violation; terminated screen on `session:closed`.
- **Navigation (`ui/NavGraph.kt`):** Pairing → Scan → Face Check → Exam → Terminated, with foreground service started on pair, stopped on restart.
- **Model asset:** `app/src/main/assets/face_landmarker.task` (MediaPipe, ~6 MB). Not committed — download once per dev machine (see README).
- **Revert:** `git revert` this commit.

## android-0.3.0 — 2026-12-05 — Android Phase 1+2: pairing (QR scan, socket) + 360° room scan

- **What & why:** Implements Phases 1 and 2 from `plan.md`. The Android secondary app can now pair with the primary by scanning the exam QR code (ML Kit barcode), join the session via Socket.IO, perform a 10-second 360° room scan using the rear camera, and upload structured scan evidence to the server.
- **Phase 1 — Pairing:**
  - `pairing/SocketManager.kt` — thin Socket.IO wrapper (reconnect, auth token).
  - `pairing/PairingViewModel.kt` — manages connecting → paired → terminated state.
  - `pairing/QrScanScreen.kt` — ML Kit QR scanner with CameraX (rear cam), decodes `?sid=&tok=` from the exam URL.
  - `pairing/PairingScreen.kt` — Compose screen wiring QR scan → pairing flow.
- **Phase 2 — 360° Room Scan:**
  - `scan/ScanConstants.kt` — all detection constants, mirroring `ANDROID_DETECTION_SPEC.md §5` at v3.5.42.
  - `scan/ScanDetection.kt` — pure algorithms: `HeadingBinTracker` (10° bins, oscillation-immune), `ScreenObjectTracker` (Layer 3 cross-frame identity), `SceneDiversityTracker` (16×12 grayscale signature), `ThreatAccumulator` (persistence filter), `iou`/`containment`/`distinctObjects`, `frameSignature`/`signatureDistance`.
  - `scan/ScanViewModel.kt` — 10 s scan orchestration: rotation sensor (`TYPE_ROTATION_VECTOR`), 300 ms ML Kit detection cycles, 8 Hz heading stream to primary, scene diversity, screen tracker, laptop-must-be-seen check, phone-side pass gates (rotation coverage ≥ 270° distinct bins, scene diversity ≥ 5 distinct scenes), HTTP POST evidence JSON to `/api/recordings/:sessionId/scan-android`.
  - `scan/ScanScreen.kt` — Compose screen with CameraX rear camera preview, ML Kit object detection (stream mode, COCO labels), state-driven overlay UI (waiting → ready → scanning → uploading → passed/issues/error).
- **Service & navigation:**
  - `service/ExamForegroundService.kt` — foreground service (`foregroundServiceType="camera"`) to keep the process alive on screen-off.
  - `ui/NavGraph.kt` — Compose Navigation: Pairing → Scan → (Phase 3 placeholder).
- **Server:** `server/src/routes/recordings.ts` — new `POST /api/recordings/:sessionId/scan-android` endpoint; accepts the structured JSON evidence, saves to `recordings/:sid/scan-android.json`, emits `ROOM_SCAN_DONE` to room + proctors (same as the WebM path, so the primary's state machine is unchanged).
- **Dependencies added:** CameraX 1.3.4, ML Kit barcode + object-detection 17.x, Socket.IO Java client 2.1.0, OkHttp 4.12.0, WorkManager 2.9.1, Hilt Work, Navigation Compose, Accompanist Permissions.
- **Revert:** `git revert` this commit.

## android-0.1.0 — 2026-12-05 — Android Phase 0: project scaffold + wire contract + detection spec
- **What & why:** first step of `plan.md` (native Android secondary app). Adds the Gradle/Compose/Hilt project at `apps/android`, Kotlin mirrors of the socket contract, a single detection spec shared by web and Android, and CI. No behaviour change to web, server or proctor.
- **Files added:** `apps/android/**` (settings/build scripts, version catalog, manifest + debug cleartext config, `ProctorApp`, `MainActivity`, `HomeScreen` shell, `AppConfig` DI, `shared/Payloads.kt`, generated `shared/SocketEvents.kt`, `WireContractTest`); `scripts/gen-kotlin-events.mjs` (generates/checks `SocketEvents.kt` from `packages/shared/src/events.ts`); `docs/ANDROID_DETECTION_SPEC.md`; `.github/workflows/android.yml`.
- **Open decision recorded in the spec (§0):** with an Android secondary, detection on the phone camera moves from the laptop to the phone; the primary must skip secondary-feed analysis for those sessions or violations double-count.
- **Not yet verified locally:** this machine has no Android SDK / JDK 17; the build is verified by the GitHub Actions run. No Gradle wrapper committed yet (create it on first open in Android Studio).
- **Revert:** `git revert` this commit (source is now in git — https://github.com/vgmgithub/360proctor).

## v3.5.42 — 2026-07-07 — Looking-away rebuilt: roll-corrected IOD-normalized pitch + calibrated-baseline-only + median filter (fixes "everything is Looking Down")
- **Symptom:** almost every head movement classified as "Looking Down".
- **Root causes (4, compounding):** (1) down was judged against a hardcoded baseline (0.30) far below real resting pitch — a laptop camera looks UP at the face — so `downMag` was positive at rest and the tightly-gated runtime calibration often never fired; (2) pitch was normalized by the noisy face-box height, which shrinks under yaw → sideways turns inflated pitch and leaked into "down"; (3) the classifier took a raw `max()` of mixed-unit magnitudes, which the chronically-inflated down term won; (4) on face loss with a body present the direction defaulted to `'down'`. Plus: no roll correction (head tilt bled into both axes) and no smoothing of raw angles.
- **Fix (per the approved looking-away design):** `readFacePose` rebuilt — roll-corrected face frame (yaw along the eye line, pitch perpendicular to it), pitch normalized by INTER-OCULAR span (scale-invariant, yaw-decoupled), collapsed-eye faces return null instead of fake zeros. Decision layer rebuilt — median-of-3 spike filter on raw angles; up/down verdicts REQUIRE the calibrated per-person baseline (capture gate widened to |yaw|<0.15; no default ever judged); axes compete on normalized scores (deviation ÷ own threshold) with a 1.2× dominance margin (ambiguous diagonals hold the prior verdict); face-loss holds the last trajectory or stays silent — no 'down' default. Gaze cadence 2000→1000 ms so the median doesn't double latency (fires ≈3 s into a sustained movement). Pitch deltas rescaled for the new units and asymmetry corrected (down 0.40 > up 0.30 — mild down-glance is normal posture). eyeRatio/frontal semantics preserved → angle-check and facing-phone unaffected.
- **Files changed:** `apps/web/src/lib/detection.ts` (readFacePose), `apps/web/src/hooks/useDetectionLoop.ts` (classifier + median buffer + calibration gate + cadence), `apps/web/src/lib/constants.ts` (rescaled deltas, new `LOOKING_AWAY_SAMPLE_MS/MEDIAN_WINDOW/DOMINANCE`, version bump), `docs/LOOKING_AWAY.md` (new — full review + design doc).
- **Regression:** type-check + build clean; 21-assertion logic suite passed, including synthetic-rig reproductions of the old formula's roll- and yaw-leak into pitch. Pitch deltas need on-device tuning (debug panel shows live pitch + baseline).
- **Backup:** backups/2026-07-07_v3.5.42_looking-away-pitch-fix/ (pre-edit snapshot).
- **Deploy:** web only — `apps/web/dist/*` → `/home/sites/360poc/`. Server unchanged.
- **Revert:** copy files from backups/2026-07-07_v3.5.42_looking-away-pitch-fix/ back over the listed paths, then rebuild.

## v3.5.41 — 2026-07-07 — Angle check: phone-move re-check now actually completes (root-cause fix)
- **Symptom:** phone movement was detected mid-exam (📳 banner + debug row fired), but the camera-angle validation was not re-triggered in any consequential way afterward.
- **Root cause:** the v3.5.34 `SESSION_PHONE_MOVED` handler cleared the vote buffer and nulled `angleOk`, but left three things standing: (1) `lastAngleCheckRef` — the pose sampler kept waiting out its 900 ms cadence before the first fresh sample; (2) `angleGaveUpRef` — **the silent-failure path**: if the candidate entered the exam via the 25 s same-angle give-up (unverified placement), the verdict applier skips *false* verdicts while latched and nothing can clear the latch mid-exam except a *true* verdict — so after the handler nulled `angleOk`, a bad reposition produced verdicts that were computed but never **applied**; `angleOk` stayed `null` for the rest of the exam (no off-angle warning, no phone-side angleWarn, and the exam-time null deliberately has no timeout, so it never resolved); (3) `angleVerified` kept claiming the old placement's "verified" status.
- **Fix (smallest possible — 3 lines in the handler):** reset `lastAngleCheckRef` (next tick samples immediately), clear `angleGaveUpRef` (a physical move voids a give-up about a placement that no longer exists), `setAngleVerified(false)` (same reset the loop's own fast-recovery does). Implements the approved differential-azimuth design's IMU-trigger rule — "physical move ⇒ void all prior trust ⇒ re-verify" — within the current heuristic. Safe: the event only fires mid-exam (v3.5.37 gate), the latch cannot re-set during the exam, exam-time `angleOk=false` is advisory-only, and face-check behavior is untouched. Detection loop **not modified**.
- **Files changed:** `apps/web/src/hooks/usePrimarySocket.ts` (handler + 3 new params in the interface), `apps/web/src/App.tsx` (call site passes `lastAngleCheckRef`, `angleGaveUpRef`, `setAngleVerified`), `apps/web/src/lib/constants.ts` (version bump), `docs/ANGLE_VALIDATION.md` (new §5.1 root-cause section, updated §5/§7).
- **Regression:** web type-check + production build clean; `useDetectionLoop.ts` untouched; server/shared untouched.
- **Backup:** backups/2026-07-07_v3.5.41_phone-move-recheck/ (pre-edit snapshot of all four files).
- **Deploy:** web only — `apps/web/dist/*` → `/home/sites/360poc/`. Server unchanged.
- **Revert:** copy files from backups/2026-07-07_v3.5.41_phone-move-recheck/ back over the listed paths, then rebuild.

## v3.5.40 — 2026-07-07 — Room scan hardening: IMU false-pass fix + cross-time screen tracker + scene diversity + laptop-required
- **What & why:** Architecture review of the 360° room scan found two ways it could pass a bad scan: (1) the rotation-coverage gate summed `Σ|Δheading|` across the whole scan, so wiggling the phone ±20° (or plain sensor jitter) could sail past the 270° threshold without any real turn — fixed by switching to distinct 10°-heading-**bin** coverage (revisited bins add nothing). (2) a second laptop appearing **later** in a sensor-less scan (iOS permission denied) was silently merged into the original — the only cross-position check depended on heading data that never arrived. Added a pure bbox+heading screen tracker (Layer 3) that gives screens cross-frame identity even without the sensor, flagged as a soft "review" issue (evidence frames attached) since it can't be as certain as heading-based detection. Also added two previously-missing checks: scene-diversity keyframe signatures (catches a ceiling sweep or in-place spin, which beats both the IMU and motion gates) and a laptop-must-be-seen requirement (a pan that never shows the exam machine proves nothing).
- **Scope:** room-scan module only — phone-side scan gates, primary's fast scan-detection loop, and scan aggregation. The 1 Hz exam-monitoring loop, pairing, face-check, angle validation, and the violation framework were not touched.
- **Files changed:** `apps/web/src/App.tsx` (phone-side heading-bin accumulation replacing the rotation sum; primary-side sensor-less Layer 3 verdict, laptop-missing check, scene-diversity check, new refs/resets); `apps/web/src/hooks/useDetectionLoop.ts` (scene-signature sampling, laptop-seen counter, tracker wiring in the scan-only fast loop); `apps/web/src/lib/constants.ts` (new `SCAN_HEADING_BIN_DEG`, `SCAN_SCENE_*`, `SCAN_LAPTOP_SEEN_*`, `SCREEN_TRACK_*` tunables, version bump to v3.5.40); `apps/web/src/lib/detection.ts` (`distinctObjectBoxes`, `angularDiff`, `signatureDistance`, `updateScreenTracks` — all pure, unit-tested); `apps/web/src/lib/media.ts` (`frameSignature`); `apps/web/src/lib/messages.ts` (labels/advice for the two new issue types); `docs/ROOM_SCAN.md` (rewritten with root causes, new layers, updated requirement statuses).
- **Regression testing:** `@360/shared`, `server`, and `@360/web` all type-check and build clean; confirmed zero changes inside the 1 Hz exam loop and zero changes to server/shared/proctor. A 26-assertion standalone logic suite (IMU bin math, tracker association rules, scene-signature distance) passed — it caught and drove a real fix (an IoU-recency gate) before this shipped. Device-level verification of the scene-diversity thresholds on a real phone pan is still pending.
- **Backup:** **none available** — edits were made without a pre-edit snapshot (process gap; backups/ hasn't been kept current since `v3.5.4`, so this predates this change). The only rollback point is whatever is currently live at `/home/sites/360poc/` — untouched until this build is deployed.
- **Deploy:** web only — `apps/web/dist/*` → `/home/sites/360poc/` (whole folder — Vite hashes asset filenames every build). Server unchanged.
- **Revert:** if a problem surfaces after deploy, re-deploy whatever `dist/` was live immediately before this change (keep a copy of the currently-live `dist/` on the server, or in your own archive, **before** overwriting it with this build).

## v3.5.19 — 2026-06-24 — Face-check: "face the laptop" works here too, isn't counted, + editable violation limits
- **"Face the laptop" now works on Face Check (not just the exam):** the v3.5.18 rewrite already runs the dual-camera facing check for `front_cam`/`ready`/`exam` with no `angleOk` gate, so it fires during face-check once this build is deployed. (The earlier build the user tested gated it on `angleOk`, which is only reliably true by exam time — hence "works on Take Exam but not Face Check".)
- **"Face the laptop" is guidance, NOT a counted violation:** it never increments a `SessionFlag`. Additionally, while the candidate is turned toward the phone (`facing_phone` active) the laptop's `no_face` flag is **suppressed** — turning to the phone makes the laptop see a profile, which previously could have racked up a `no_face` strike. Now that's covered by the (non-counting) reminder instead. Tracked via `facingPhoneRef`.
- **The flags that DO carry a termination limit are now listed on the primary's face-check page**, each with an **editable limit**: No Face, Multiple People, Mobile Detected, Extra Device, Tab Switch. Defaults come from the **last-used values** (persisted in `localStorage` under `ef-thresholds-v1`), falling back to the built-in defaults (5/5/5/5/3). Edit the numbers before pressing Take Exam; they lock once the exam starts.
- **Termination uses the edited limits:** the chosen threshold is sent in each `EXAM_FLAG` payload (and the tab-switch emit), so the server's `SessionFlag` is created with that limit and terminates the session when `count` reaches it. No server change — the server already honours `payload.threshold`.
- **Files changed:** `apps/web/src/App.tsx` — `FLAG_TYPES`/`loadFlagThresholds()`, `flagThresholds` state + `flagThresholdsRef` + localStorage persistence, editable limits panel on face-check, `facingPhoneRef` + `no_face` suppression, threshold wired into both flag emits; `apps/web/src/styles.css` — `.flag-limits*` styles + defined the missing `--surface-3` token.
- **Deploy:** web only — `apps/web/dist/*` → `/home/sites/360poc/`. Server unchanged.
- **Rollback:** redeploy `web-dist-v3.5.18.zip`, or reverse the documented change.

## v3.5.18 — 2026-06-24 — "Face the laptop" flag: fixed (now fires) + dual-camera accuracy
- **Why it wasn't showing:** the facing-phone check was gated on `angleOk === true` (only ran once the cameras were *confirmed* at different angles) and used a strict absolute yaw threshold (0.20). With the angle check being flaky and a side-placed phone always showing some yaw even when looked at, the flag was effectively suppressed.
- **New, more accurate method — compare both cameras (head-gaze):** the candidate is "looking at the phone" when the **phone's view of the face is clearly more frontal than the laptop's**. The phone sits to one side, so facing the laptop → phone sees a profile; turning to the phone → phone sees frontal while the laptop sees a profile. Verdict: `|yaw_phone| < FACING_PHONE_YAW_MAX (0.28)` **and** (`|yaw_laptop| − |yaw_phone| > FACING_PHONE_MARGIN (0.12)` **or** the laptop can't see the face at all — fully turned away). Sustained > `FACING_PHONE_MS` (2s).
- **Benefits:** no dependency on the `angleOk` verdict (so it actually fires, in face-check and exam); self-cancels when the two cameras are co-located (both yaws match → never false-fires); tolerant of the side-placement offset because it's relative, not absolute.
- **Debug:** the 🐛 panel now shows a live **"facing phone now? YES/no"** readout plus the `FACING_PHONE_MARGIN`, so the thresholds can be tuned by eye.
- **On true eye/iris tracking:** this head-pose comparison is the robust, lightweight signal — turning to a side-placed phone is a clear head movement. Pixel/iris gaze (eyes-only glances with the head still) would need a heavier model (e.g. face-landmarks-detection with iris refinement); deferred unless head-pose proves insufficient in testing.
- **Files changed:** `apps/web/src/App.tsx` — rewrote the Step 3.5 facing detection (dual-camera comparison, removed `angleOk` gate), retuned `FACING_PHONE_*` constants (+`FACING_PHONE_MARGIN`), added the facing readout to the debug panel.
- **Deploy:** web only — `apps/web/dist/*` → `/home/sites/360poc/`. Server unchanged.
- **Rollback:** redeploy `web-dist-v3.5.17.zip`, or reverse the documented change.

## v3.5.17 — 2026-06-24 — Scan issues: specific, actionable remediation per detected issue
- **What & why:** The scan-issues screen listed the specific detection (e.g. "Someone is in the room 79%") but the guidance below it was the generic "Remove prohibited items, then retry the scan." Now the guidance is **specific to what was actually found**, derived per issue and de-duplicated:
  - person / multiple people → "Make sure you are alone — ask anyone else to leave the room."
  - phone → "Remove any extra mobile phone from the room (only your paired phone is allowed)."
  - laptop / monitor / screen / TV → "Only your exam computer is allowed — switch off or remove any extra laptop, monitor or TV."
  - no candidate → "Stay seated and keep your face in front of the laptop camera during the scan."
  - fallback → "Remove the flagged item, then retry the scan."
- Multiple issues each get their own bullet; identical advice is shown once. The specific per-issue rows (label · confidence · source) are unchanged above.
- **Files changed:** `apps/web/src/App.tsx` — new `scanIssueAdvice()` helper + advice list in the `scan_issues` render; `apps/web/src/styles.css` — `.scan-advice`.
- **Deploy:** web only — `apps/web/dist/*` → `/home/sites/360poc/`. Server unchanged.
- **Rollback:** redeploy `web-dist-v3.5.16.zip`, or reverse the documented change.

## v3.5.16 — 2026-06-24 — Both secondary flags use the same danger style
- **What & why:** The "face the laptop" flag previously used the amber looking-away banner style while "face not visible" used the red danger style. Per request, both flags now use the identical `alert alert--danger` style, stacked below the "Room scan passed" card.
- **Files changed:** `apps/web/src/App.tsx` — changed the facing_phone banner's class from `looking-away-banner looking-away-banner--secondary` to `alert alert--danger`.
- **Deploy:** web only — `apps/web/dist/*` → `/home/sites/360poc/`. Server unchanged.
- **Rollback:** redeploy `web-dist-v3.5.14.zip`, or reverse the documented change.

## v3.5.15 — 2026-06-24 — Secondary flags moved below the "Room scan passed" card + reworded
- **What & why:** The two phone-camera flags previously rendered at the very top of the screen (above the camera preview). Moved them to sit **directly below the "✅ Room scan passed! Front camera active" card**, as requested, so all secondary-camera guidance lives in one place.
- **Two flags (same detection logic, new copy/placement):**
  - facing the phone → "👀 Please face the laptop / primary device — don't look at this phone."
  - no face in phone view → "⚠️ Face not visible on the secondary camera."
- Both still only render in the phone's `front_cam` (face-check/exam) state and are driven by the primary's `SESSION_FACE_ALERT.hint` (no_face / facing_phone), with the `angleOk`-gating from v3.5.13 intact.
- **Files changed:** `apps/web/src/App.tsx` — removed the top-of-screen banners; added both flags inside the front_cam card group.
- **Deploy:** web only — `apps/web/dist/*` → `/home/sites/360poc/`. Server unchanged.
- **Rollback:** redeploy `web-dist-v3.5.14.zip`, or reverse the documented change.

## v3.5.14 — 2026-06-24 — Debug overlay: live face-yaw of both cameras (threshold tuning)
- **What & why:** A "🐛 Debug" toggle in the primary header. When on, a fixed panel (bottom-left) shows the live face-**yaw** read off **both** cameras every detection cycle, so the angle thresholds can be set empirically instead of guessed.
- **Panel shows:** Primary (laptop) yaw · Secondary (phone) yaw · `|Δ yaw|` (the camera-separation signal) · the current `ANGLE_YAW_DIFF_THRESHOLD` (angle passes if |Δ| > this) · `FACING_PHONE_YAW_MAX` (facing-phone if |sec| < this) · the live `angleOk` verdict. Footer reminds: 0 ≈ facing the camera, ±0.4 ≈ strong profile.
- **How to tune:** turn Debug on, position the phone where you want "different angle" to pass, read `|Δ yaw|`, and set `ANGLE_YAW_DIFF_THRESHOLD` just below it. For the facing-phone nudge, look straight at the phone and read the Secondary yaw, then set `FACING_PHONE_YAW_MAX` just above that. Both constants live at the top of `apps/web/src/App.tsx`.
- **Cost:** the extra face-api pass on both feeds runs **only while Debug is on** (gated by `debugRef`), so it adds zero load in normal use.
- **Files changed:** `apps/web/src/App.tsx` — `debug`/`debugVals` state, `debugRef`, debug sampling block in the detection loop, header toggle + panel, `fmtYaw` helper; `apps/web/src/styles.css` — `.debug-toggle` + `.debug-panel`.
- **Deploy:** web only — `apps/web/dist/*` → `/home/sites/360poc/`. Server unchanged.
- **Rollback:** redeploy `web-dist-v3.5.12.zip`, or reverse the documented change.

## v3.5.13 — 2026-06-23 — "Face the laptop" alert now also fires during face-check (not just exam)
- **What & why:** v3.5.12 only ran the *facing-phone* detection during the exam, so on the face-check screen — where the candidate is actively being tested — looking at the phone produced no nudge. Now the "look at the laptop" guidance runs through **both face-check and exam**.
- **Guard against false positives:** the `facing_phone` verdict is now gated on `angleOk === true` — i.e. only after the two cameras are confirmed at genuinely **different angles**. Rationale: if the phone is co-located with the laptop it sees the same frontal face the laptop does, so it would wrongly fire "face the laptop" even while the candidate *is* facing the laptop. Until the angle is confirmed, the existing "same angle — move the phone" warning guides positioning instead; once confirmed (and it stays confirmed through the exam), the facing-phone nudge takes over. No more contradictory double-banner.
- **Wording:** banner now reads "👀 Face the laptop / primary device — don't look at this phone."
- **Files changed:** `apps/web/src/App.tsx` — removed the exam-only gate on the facing-phone face-api sample, added the `angleOk === true` gate to both the sampling and the verdict, updated banner copy.
- **Deploy:** web only — `apps/web/dist/*` → `/home/sites/360poc/`. Server unchanged.
- **Rollback:** redeploy `web-dist-v3.5.12.zip`, or reverse the documented change.

## v3.5.12 — 2026-06-23 — Secondary face guidance: correct "no face" + new "look at the laptop"
- **Problems reported on the PWA:** (1) the "No face detected — look at the camera" banner appeared at the wrong time — it was driven by `faceCount = min(primaryFaces, secondaryFaces)`, so it fired whenever the **primary** lost the face even though the **phone** could see it fine. (2) There was no message telling the candidate to look back at the laptop when they stared at the phone.
- **Why it has to be primary-computed:** the phone (secondary) streams video but runs no AI itself — the **primary** runs COCO-SSD + face-api on the phone's WebRTC feed. So the primary now derives a phone-specific `hint` and sends it.
- **New signal (`FaceAlertPayload.hint`, optional):**
  - `'no_face'` — COCO-SSD sees **no person** in the phone's own view → phone shows "⚠️ Face not detected — make sure your face is visible to this camera." (fires on the phone's own camera state, not the laptop's — fixes problem 1).
  - `'facing_phone'` — during the exam, the phone normally sees the candidate at an angle (it's placed to one side). If face-api reads a **near-frontal** face (`|yaw| < FACING_PHONE_YAW_MAX` = 0.20) **sustained > `FACING_PHONE_MS` (2s)**, the candidate is staring at the phone → phone shows "👀 Look at your main screen (laptop) — not this phone." (problem 2).
  - `'ok'` — clears the banner.
  - Emitted **only when the hint changes** (no per-frame spam). Banners render only in the phone's `front_cam` (face-check/exam) state and clear on scan retry / terminate / re-pair.
- **Type-only shared change:** added optional `hint` to `FaceAlertPayload` in `packages/shared/src/types.ts`. Interfaces emit no JS, and the server just relays the payload object verbatim — so **no shared or server rebuild/redeploy** is needed; the field rides along automatically.
- **Files changed:** `packages/shared/src/types.ts` (type), `apps/web/src/App.tsx` (primary: new `FACING_PHONE_*` constants, `secFacingSinceRef`/`lastSecHintRef`/`lastSecFaceCheckRef`, Step 3.5 secondary-guidance block replacing the old min-based emit; secondary: `secHint` state replacing `faceAlert`, new handler + two banners + resets).
- **Deploy:** web only — `apps/web/dist/*` → `/home/sites/360poc/`. Server unchanged.
- **Rollback:** redeploy the last discrete bundle on disk (`web-dist-v3.5.10.zip`), or reverse the documented change. (v3.5.11 was built but folded into this v3.5.12 bundle without a separate zip.)

## v3.5.11 — 2026-06-23 — Redesign: camera-angle check now compares BOTH cameras (dual-view)
- **Why the old check was wrong:** it judged the angle from the *secondary* camera's face yaw alone. But a single camera's yaw only tells you where the candidate is *looking relative to that camera* — which they can change freely by glancing around — not the phone's physical angle versus the laptop. So the signal measured the wrong thing: a phone placed to the side but looked-at reads "frontal" (false same-angle), and a phone beside the laptop that the candidate isn't facing reads "profile" (false different-angle). Hence "not working perfect".
- **New approach (geometrically sound):** sample the apparent head-yaw in **both** cameras at the same instant and take the **difference** `|yaw_secondary − yaw_primary|`. The difference cancels out where the candidate is looking and equals the **angular separation between the two cameras around the head**:
  - cameras co-located (phone beside/above laptop) → both see the same pose → diff ≈ 0 → **same angle → warn/block**.
  - cameras well apart → poses differ → diff large → **different angle → pass**.
  - secondary in a strong profile that face-api can't land-mark while COCO-SSD still sees a person there → itself proof of a steep different angle → pass.
- **Robustness:** one sample every `ANGLE_SAMPLE_INTERVAL_MS` (0.9s); a rolling majority vote over the last `ANGLE_SAMPLE_WINDOW` (5) samples (min `ANGLE_MIN_SAMPLES` = 3) drives the verdict, so a single noisy read can't flip it. The verdict updates continuously, so **correcting the angle clears the warning within ~2s**. Transition to *ready* now requires a positive verdict (`angleOk === true`), with a `ANGLE_CONFIRM_TIMEOUT_MS` (9s) fallback that stops blocking if neither camera can be land-marked — so the candidate can never deadlock.
- **Threshold:** `ANGLE_YAW_DIFF_THRESHOLD` = 0.18 (normalised yaw units, ≈ a clear 15–20° camera separation). All five constants are tunable at the top of `App.tsx`. Removed the obsolete single-camera `ANGLE_DIFF_THRESHOLD`.
- **UI:** clearer instruction — "Place the phone to one side — about a 30–45° angle from the laptop — so the two cameras see you from different directions."
- **Files changed:** `apps/web/src/App.tsx` — new constants + `angleSamplesRef`/`angleConfirmStartRef`; rewritten angle-sampling block in the face-check branch; angle-state resets on scan-pass, face-loss, and `resetToIdle`; warning copy.
- **Deploy:** web only — `apps/web/dist/*` → `/home/sites/360poc/`. Server unchanged.
- **Rollback:** redeploy the previous built bundle (`web-dist-v3.5.10.zip`), or reverse the documented change.

## v3.5.10 — 2026-06-23 — Fix: face-check "same angle" warning never cleared after correcting the angle
- **Symptom:** On the face-check step, once the "Secondary camera is at the same angle as the laptop camera" warning appeared, it stayed even after the candidate moved the phone to a clearly different angle. The identity counter also ran away (e.g. "31/3") because the flow was blocked from advancing to *ready*.
- **Root cause:** The angle check reads the secondary camera's face yaw via face-api's TinyFaceDetector. When the candidate turns to a strong profile (the *correct* "different angle"), the detector usually **can't find a frontal face** → `secResult` is null → the old code's "if no face found, keep previous result" branch froze the stale `false`, so `angleOk` never flipped back to true and the warning never cleared. (A strong profile also collapses the eye-span in `computeYaw`, which can return ~0 = "frontal", compounding it.)
- **Fix:** We're already inside the `bothOneFace` branch, so COCO-SSD has confirmed exactly one person in the secondary view. So a null landmark read now means "person present but not facing the phone head-on" = a different angle = **pass**. The angle verdict is now: face detected → use yaw vs `ANGLE_DIFF_THRESHOLD`; face not detected (or detector error) → pass. A corrected angle therefore always clears the warning and advances to *ready*.
- **Also:** clamped the face-streak counter at `FACE_STREAK_REQ` so the UI no longer shows a runaway "31/3" while the angle check settles (the gate only needs `>= FACE_STREAK_REQ`).
- **Files changed:** `apps/web/src/App.tsx` — angle-check verdict logic + streak clamp in the face-check detection branch.
- **Deploy:** web only — `apps/web/dist/*` → `/home/sites/360poc/`. Server unchanged.
- **Rollback:** redeploy the previous built bundle (`web-dist-v3.5.9.zip`), or reverse the documented change.

## v3.5.9 — 2026-06-23 — Secondary (PWA): "Scan a new QR code" from the terminated screen
- **What & why:** When a session was terminated, the mobile PWA showed a dead-end "Session Terminated" screen — the only way to pair again was to force-quit and relaunch the app. Added a **"⟲ Scan a new QR code"** button that returns the candidate to the in-app QR scanner for a fresh pairing.
- **Behaviour:** `resetToQrScanner()` tears down the secondary's camera stream, WebRTC peer connection, scan/continuous recorders and timers; resets the pairing/scan/cam state and the `isPaired`/`camStarted`/`sessionId`/`pendingOffer` refs; clears any `?sid&tok` from the URL (`history.replaceState`) so a reload can't silently re-pair to the dead session; and sets `pairParams = null`. That last step both runs the existing socket-cleanup effect (disconnect) and re-renders `SecondaryView` into `<QrScanGate>`, so the rear camera reopens ready to scan the next exam QR.
- **Scope:** Secondary/PWA only. The primary's terminated screen already had its own "Back to Start" button (`resetToIdle`) — unchanged.
- **Files changed:** `apps/web/src/App.tsx` — new `resetToQrScanner` callback + button in the SecondaryView terminated overlay.
- **Deploy:** web only — `apps/web/dist/*` → `/home/sites/360poc/`. Server unchanged.
- **Rollback:** redeploy the previous built bundle (`web-dist-v3.5.8.zip`), or reverse the documented change in `apps/web/src/App.tsx`.

## v3.5.8 — 2026-06-23 — Scan rules per spec: no-candidate flag, laptop counting, clearer labels
- **What & why:** Tightened the 360° scan AI-check rules to match the agreed proctoring spec, and made the issue labels human-readable.
- **Primary camera (candidate-facing webcam):**
  - **NEW — "No candidate visible":** the candidate must remain seated facing the laptop during the scan. The primary frames are now counted; if the camera ran (≥3 frames) but a person was present in fewer than `SCAN_MIN_THREAT_FRAMES` (2) of them, a "No candidate visible on primary camera" issue is raised (with a snapshot). Presence uses a lenient `SCAN_PERSON_PRESENCE_SCORE` (0.45) so a weakly-detected but seated candidate isn't falsely flagged.
  - **Multiple people:** >1 person (at 0.65) still flags "Multiple people detected".
  - Cell phone still ignored on primary (it's the candidate's secondary device).
- **Secondary camera (mobile rear cam):**
  - **Single person → "Someone is in the room":** any person detected (≥0.65, persisted ≥2 frames) is reported with that wording.
  - **Laptop counting:** 1 laptop in view = the exam PC = no issue. Only when **a single frame shows >1 laptop** is it flagged, and the reported count is the **peak per-frame count** (e.g. "2 laptops detected"). Same rule for tv/monitor. This is the only robust way to count distinct laptops from a panning scan — same laptop across frames is not double-counted; two laptops co-visible in a frame are.
  - Cell phone in room still flagged.
- **Labels:** new `scanIssueLabel(cls, source, count)` maps raw COCO classes to readable strings shown on both the primary's issues card and the proctor dashboard ("Someone is in the room", "2 laptops detected", "Mobile phone detected in room", etc.). `ScanIssuesPayload.label` is a free string, so no shared-type/server change was needed.
- **Implementation:** scan detections now carry a per-frame `count`; new `scanPrimaryFramesRef` / `scanPrimaryPersonFramesRef` counters (reset on every scan start in `requestScan`/`retryScan`); processing step computes peak count per group and prepends the no-candidate issue. Builds on the v3.5.7 confidence + persistence guards.
- **Tunables (top of `apps/web/src/App.tsx`):** `SCAN_THREAT_MIN_SCORE`, `SCAN_PERSON_PRESENCE_SCORE`, `SCAN_MIN_THREAT_FRAMES`.
- **Files changed:** `apps/web/src/App.tsx` only.
- **Deploy:** web only — `apps/web/dist/*` → `/home/sites/360poc/`. Server unchanged.
- **Rollback:** v3.5.5–v3.5.8 were edited in-place (not pre-snapshotted to `backups/`). To roll back the live site, redeploy the previous built bundle — `web-dist-v3.5.7.zip` (or earlier) → `/home/sites/360poc/`. To roll back source, reverse the changes documented in this entry.

## v3.5.7 — 2026-06-23 — Scan accuracy: kill false-positive "Person" detections
- **Problem:** Room scan flagged "Person 59% (secondary)" when no person was present. The phone's rear camera was pointed at the laptop, whose screen showed the proctor app displaying the candidate's own face (the primary video feed). COCO-SSD `lite_mobilenet_v2` detected that *on-screen* face as a real person at low confidence, failing the scan.
- **Root causes:** (1) Generic 0.35 confidence threshold — any weak guess became a hard failure. (2) No persistence — a single bad frame out of ~10 failed the entire scan.
- **Fix 1 — per-class confidence thresholds:** Replaced the blanket 0.35 with `SCAN_THREAT_MIN_SCORE` — person 0.65, cell phone 0.55, laptop/tv/monitor 0.60 (default 0.60). Applied to both the trigger condition (`countInPreds`) and the threat-recording (`addScanThreat`). The 59% person no longer crosses the 0.65 bar.
- **Fix 2 — multi-frame persistence:** During the 10s scan (~10 detection cycles at 1fps), each `label::source` threat is counted. In the processing step, only threats seen in **≥ `SCAN_MIN_THREAT_FRAMES` (2)** cycles survive. Genuine objects stay in view as the camera pans; momentary misdetections appear in a single frame and are discarded. Transient discards are logged (`[scan] N transient detection(s) discarded`). The reported confidence per issue is now the **highest** sample in the group, not the first.
- **Scope:** Scan phase only. Exam-phase flag thresholds (no_face/multi_face at 0.55, mobile/laptop at 0.35) left untouched to avoid destabilising the tuned termination logic — a candidate follow-up if exam false-positives surface.
- **Not done (heavier options, noted for later):** swapping to the full `mobilenet_v2` weights (more accurate, ~4× larger model file to self-host) and bounding-box-area filtering (reject small on-screen faces). Threshold + persistence resolves the demonstrated failure without either.
- **Tunables (all top of `apps/web/src/App.tsx`):** `SCAN_THREAT_MIN_SCORE`, `SCAN_THREAT_DEFAULT_SCORE`, `SCAN_MIN_THREAT_FRAMES`.
- **Files changed:** `apps/web/src/App.tsx` — new constants, per-class threshold in `addScanThreat` + scan-block conditions, persistence filter in the processing `useEffect`.
- **Backup:** `backups/2026-06-23_v3.5.7_scan-accuracy/`
- **Deploy:** web only — `apps/web/dist/*` → `/home/sites/360poc/`. Server unchanged.
- **Revert:** copy `apps/web/src/App.tsx` from backup, rebuild web, redeploy.

## v3.5.6 — 2026-06-23 — Hotfix: primary scan-stuck recovery (Cancel button + 45s auto-reset)
- **Problem:** When the phone's scan upload stalled and the candidate tapped "Reset and wait for new scan request" (v3.5.3 recovery card), the secondary went back to `waiting` correctly — but the primary stayed stuck in `scanning` forever. `ROOM_SCAN_DONE` never arrived so the primary had no trigger to leave that state. The "Start 360° Room Scan" button only appears in `paired` state, so the examiner had no way to restart the scan.
- **Fix — Cancel button:** A "Cancel Scan" button now appears immediately on the primary while in `scanning` state. Clicking it resets `scanDetectionsRef`, shows an alert "Scan cancelled — click Start 360° Room Scan to retry", and sets state back to `paired`. The "Start 360° Room Scan" button re-enables (WebRTC + AI stay alive, just the scan state resets).
- **Fix — auto-timeout:** A 45-second `setTimeout` starts whenever the primary enters `scanning`. If `ROOM_SCAN_DONE` never arrives, it auto-resets to `paired` with an 8-second alert "Scan upload timed out — tap Start 360° Room Scan to retry". Timer is cancelled immediately on any state transition out of `scanning` (normal completion, manual cancel, or frozen).
- **Files changed:** `apps/web/src/App.tsx` — added `scanTimeoutRef`, `useEffect` for 45s auto-reset, Cancel Scan button in scanning UI.
- **Backup:** `backups/2026-06-23_v3.5.6_scan-stuck-recovery/`
- **Deploy:** web only — `apps/web/dist/*` → `/home/sites/360poc/`. Server unchanged.
- **Revert:** copy `apps/web/src/App.tsx` from backup, rebuild web, redeploy.

## v3.5.5 — 2026-06-23 — Hotfix: 12-second grace window before "Exam Frozen" modal
- **What & why:** The primary showed "Exam Frozen / Mobile device disconnected" far too often — any brief network blip (screen-lock, cellular handoff, elevator, momentary WiFi drop) triggered the modal immediately because the server emitted `SESSION_UNPAIRED` the instant the mobile socket disconnected. Socket.IO's built-in reconnect fires within 1–5s, but the primary was already frozen before the phone could reconnect.
- **Fix (server-only):** Instead of emitting `SESSION_UNPAIRED` immediately on secondary disconnect, the server now starts a `12_000 ms` grace timer (`setTimeout`). If the secondary reconnects and calls `SESSION_JOIN` before the timer fires, the timer is cancelled silently — the primary never knows the drop happened. Only if the phone stays gone for the full 12 seconds does the primary receive `SESSION_UNPAIRED` and show the modal.
- **DB writes still happen immediately** (Device.disconnectedAt, Pairing.unpairedAt) so that `tryPair()` creates a fresh Pairing row on reconnect — no state pollution from the old connection.
- **Grace period choice:** 12 s covers typical mobile reconnect scenarios (LTE handoff ~2 s, momentary WiFi drop ~5 s, screen-lock/wake cycle ~8 s). Genuine disconnects (battery dead, network lost) surface naturally after 12 s.
- **Files changed:** `server/src/sockets/index.ts` — added `UNPAIR_GRACE_MS` constant, `pendingUnpairTimers` Map, deferred `SESSION_UNPAIRED` in disconnect handler, timer cancellation in `SESSION_JOIN` handler when `tokenRole === 'secondary'`.
- **Backup:** `backups/2026-06-23_v3.5.5_unpair-grace/`
- **Deploy:** server only — `server/dist/*` → `/home/sites/gopal/360/server/dist/`, then `pm2 restart 360poc-server`. Web bundle unchanged.
- **Revert:** copy `server/src/sockets/index.ts` from the backup, rebuild server, redeploy.

## v3.5.4 — 2026-06-23 — Scan-blob upload moved from Socket.IO to HTTP POST
- **What & why:** The room-scan WebM blob used to be sent via `socket.emit(ROOM_SCAN_DONE, { blob: ArrayBuffer })` — a single multi-MB WebSocket frame. With the server's `maxHttpBufferSize: 100 MB` confirmed via `grep -o "maxHttpBufferSize[^,)]*" /home/sites/gopal/360/server/dist/index.js`, the buffer is not the problem — but on weak mobile 4G/WiFi the WS frame itself was being silently dropped, leaving the candidate's phone forever on "Uploading scan…". Server logs would show `[socket] scan:request session=…` but never `[rec] scan saved …`. HTTP upload gives us visible status codes, browser-managed retries at the transport layer, and a clean failure path.
- **New endpoint:** `POST /api/recordings/:sessionId/scan` — `express.raw({ type: '*/*', limit: '100mb' })`, body is the WebM bytes, returns `{ ok: true, sizeBytes }` on success. Validates the session-id format (UUID), refuses empty bodies (400), surfaces save errors as 500. After persisting to `recordings/:sid/scan.webm` and inserting a `room_scan_complete` row in `session_events`, it emits `SocketEvents.ROOM_SCAN_DONE` to the session room and the proctors room — same broadcast the old socket handler did, so the primary's scan→processing state machine is unchanged.
- **Client side:** the secondary's `rec.onstop` now calls `fetch(\`${API_BASE}/recordings/${sid}/scan\`, { method: 'POST', body: blob })` instead of `socket.emit`. Errors land in the browser console with `[scan-upload] HTTP …` or `[scan-upload] network error`, so they're visible during remote debugging in a way socket-emit failures never were.
- **Backward compatibility:** the server's existing socket-based `ROOM_SCAN_DONE` handler stays in place, untouched — so an old client (or a partial rollout) still works.
- **Files changed:**
  - `server/src/routes/recordings.ts` — new `POST /:sessionId/scan` route + `setIo()` to receive the Socket.IO server reference.
  - `server/src/index.ts` — renamed sessions' `setIo` import to `setSessionsIo`, added `setRecordingsIo`, both called after the io is created.
  - `apps/web/src/App.tsx` — replaced the socket emit in `rec.onstop` with `fetch()` POST; removed the now-unused `RoomScanPayload` import.
  - `changes.md` — this entry.
- **Backup:** `backups/2026-06-23_v3.5.4_scan-multipart-upload/`
- **Deploy this version requires BOTH:**
  1. `apps/web/dist/*` → `/home/sites/360poc/` (so client uses fetch)
  2. `server/dist/*` → `/home/sites/gopal/360/server/dist/`, then `pm2 restart 360poc-server` (so server has the new POST route)
- **Revert:** copy files from the backup folder back over the listed paths, rebuild web + server, redeploy both.

## v3.5.3 — 2026-06-23 — Hotfix: scan-upload defensive timeout on secondary
- **Symptom:** Candidate's phone got stuck on "Uploading scan… please wait." indefinitely. Root cause sits anywhere in this chain: blob reaching the server → server saving blob → server relaying `ROOM_SCAN_DONE` back → primary entering 'processing' → primary emitting `SCAN_OK`/`SCAN_ISSUES` → secondary receiving it. A break at any link leaves the secondary on a forever-spinner with no recovery path. Server logs at demo time showed no `[rec] scan saved` line, so the upload itself never completed (likely large-blob upload over mobile/4G hitting socket timeout).
- **Fix:** Defensive 30-second timeout while `scanState === 'uploading'`. When the timer fires, flips a new `uploadStalled` flag → UI swaps the spinner card for a warning card with a "Reset and wait for new scan request" button. Tapping it sets `scanState='waiting'` so the existing pairing-active UI returns and the candidate can ask the examiner to re-trigger the scan (the primary already has a "Retry 360° Scan" button which clears its scanDetectionsRef and re-emits `SESSION_SCAN_REQUEST`).
- **What this does NOT do:** The underlying upload failure is not fixed here — that requires further diagnosis (server logs, network conditions, blob size). This hotfix only ensures candidates have a recoverable UX rather than a dead-end.
- **Future-proof:** The timeout window `30_000` is hard-coded next to the effect; bump if real-world uploads from poor networks take longer.
- **Files changed:** `apps/web/src/App.tsx` — new `uploadStalled` state, timer `useEffect`, conditional UI branch in the SecondaryView uploading card.
- **Backup:** `backups/2026-06-23_v3.5.3_scan-upload-timeout/`
- **Revert:** copy `apps/web/src/App.tsx` from the backup back over the original; rebuild `apps/web`.

## v3.5.2 — 2026-06-21 — "Check for updates" icon on the secondary device
- **What & why:** On the secondary (mobile PWA) device the header now has a small 🔄 icon button next to the **Sify 360° Proctor** logo. Tapping it lets a candidate or examiner force the PWA to check the server for a newer service-worker / bundle without uninstalling and reinstalling. If a new SW is already waiting in the background, the icon flips to 🆕 with a green ring; tapping then applies the update and reloads. Primary device unchanged (laptop refreshes via normal browser controls).
- **Pattern:** adapted from `C:\Apache24\htdocs\mynote\app.js` (`checkForUpdates()` + the SW registration listeners). Uses the raw `navigator.serviceWorker` API so it composes correctly with `vite-plugin-pwa`'s existing `registerType: 'autoUpdate'` machinery — no plugin config changes required. Listens to `updatefound` + `statechange` to flip the ready badge; `controllerchange` triggers exactly one reload after a SW swap.
- **States the button can show:**
  - 🔄 default → tap → "Checking for updates…" → either "You're on the latest version" or auto-applies a found update.
  - 🆕 (green ring) → a new SW is waiting → tap → "Applying update…" → page reloads with the new bundle.
  - Disabled while a check is in flight.
  - In dev (no SW registered) → "Service worker not registered" / "Updates not supported in this browser" toast.
- **Files changed:**
  - `apps/web/src/App.tsx` — new `UpdateButton` component (raw SW API, ~100 LOC); rendered next to `<SifyLogo />` in the two SecondaryView headers (active + terminated screens). Primary headers untouched.
  - `apps/web/src/styles.css` — `.update-btn`, `.update-btn--ready`, `.update-btn__icon`, `.update-toast` + `.app__header-right` flex wrapper.
  - `changes.md` — this entry.
- **Backup:** `backups/2026-06-21_v3.5.2_check-for-updates/`
- **Revert:** copy files from the backup folder back over the originals; rebuild `apps/web`.

## v3.5.1 — 2026-06-21 — Hotfix: secondary "ghost paired" after StrictMode remount
- **Symptom:** During a paired session, the phone was stuck on "Waiting for scan request…" forever. Primary fired `session:scanRequest`, server relayed it to the room, but the secondary never reacted. The secondary's UI appeared paired (badge said `active`) yet had no live socket connection — a ghost paired state.
- **Root cause:** `SecondaryView`'s socket-init effect used a `socketInitRef.current = true` early-return guard that was never reset in the cleanup. In dev with React 18 `<StrictMode>` (and on HMR), the effect runs mount → cleanup → remount. The first mount created a socket, the cleanup disconnected it, then the second mount hit `socketInitRef.current === true` and returned immediately — so no new socket was created. The original socket is permanently disconnected (manual `socket.disconnect()` disables socket.io auto-reconnect), so every relayed event (scan-request, RTC offer, looking-away, etc.) reached a dead socket.
- **Fix:** Reset `socketInitRef.current = false` and `socketRef.current = null` in the effect's cleanup. The guard now correctly prevents re-entry within a single mount lifecycle, while still allowing remount/HMR/pairParams-change to create a fresh socket.
- **Files changed:** `apps/web/src/App.tsx` — added cleanup-reset of `socketInitRef` and `socketRef` in the `SecondaryView` socket useEffect. Added a comment explaining the StrictMode gotcha so this isn't reintroduced.
- **Backup:** `backups/2026-06-21_v3.5.1_secondary-socket-hotfix/`
- **Revert:** copy `apps/web/src/App.tsx` from the backup folder back over the original; rebuild `apps/web`.

## v3.5 — 2026-06-20 — Tab/window blur detection during exam
- **What & why:** During the live exam, the primary device now watches for the candidate switching tabs or losing window focus. Any `blur` or `visibilitychange` (to hidden) event fires a new exam flag `tab_switch`. Three occurrences (`threshold: 3`, stricter than the existing 5-strike flags because tab switching is unambiguously intentional) terminates the session via the existing flag pipeline.
  - **Detector:** A focused `useEffect` mounted only while `state === 'exam'` — adds `window.blur` + `document.visibilitychange` listeners; unmounts cleanly on state change or unmount.
  - **Debounce:** Reuses the existing `lastFlagRef` map with the same 10s `EXAM_FLAG_DEBOUNCE_MS` window used by other flags, so rapid alt-tabs count as one event.
  - **Server side:** No new logic — the existing `EXAM_FLAG` socket handler upserts a `session_flags` row, atomically increments `count`, emits `EXAM_FLAG_ACK`, and broadcasts `SESSION_CLOSED` when `count ≥ threshold`. The new `tab_switch` value is added to the Sequelize ENUM.
  - **Proctor dashboard:** No code change — the existing `exam_flag` event renderer already extracts `flagType` from the payload, so `tab_switch` events appear in the event log and alert strip automatically.
- **Flag config:** `{ threshold: 3, label: 'Tab Switch', icon: '🔁' }` — three strikes vs. the standard 5 because each event is unambiguously intentional.
- **Files changed:**
  - `packages/shared/src/types.ts` — added `'tab_switch'` to `ExamFlagType` union.
  - `server/src/db/models/SessionFlag.ts` — added `'tab_switch'` to the Sequelize `ENUM(...)`. Picked up via `sequelize.sync({ alter: true })` on next server boot.
  - `apps/web/src/App.tsx` — added `tab_switch` to `FLAG_CONFIG`; new `useEffect` for blur/visibilitychange detection during exam state.
  - `changes.md` — this entry.
- **Backup:** `backups/2026-06-20_v3.5_tab-blur/`
- **Revert:** copy files from `backups/2026-06-20_v3.5_tab-blur/` back over the listed paths, rebuild `apps/web` + `server`, redeploy.

## v3.3 — 2026-06-05 — 360° scan motion detection (panning verification)
- **What & why:** During the 10-second 360° room scan, the app now analyzes **frame-to-frame motion** to verify the candidate is actually panning the phone across the room, not holding it still.
  - **How:** Every 2 seconds, captures a video frame and compares it to the previous frame. Calculates % of pixels that changed (motion).
  - **After scan:** If avg motion < 30% → shows "Panning is not done" error message + Retry button. If > 30% → scan proceeds normally to AI analysis.
  - **Goal:** Prevent candidates from cheating by holding the phone in one spot during the room scan.
- **Files changed:** `apps/web/src/App.tsx` (motion detection constants, function, refs, logic), `apps/web/src/styles.css` (.card--err)
- **Motion threshold:** 30% pixel change required over 10 seconds. Tunable constant `SCAN_MOTION_THRESHOLD`.
- **Deploy:** Upload `apps/web/dist/` → `/home/sites/360poc/` only. Hard-refresh on phone.

## v3.2 — 2026-06-05 — Camera angle check + looking-away alert (gaze detection fix)
- **What changed:** Looking-away (gaze) detection now runs **every 2 seconds** (not every 1 second) to prevent it from blocking COCO-SSD's "No Face" detection during the exam.
- **Why:** face-api was running every 1 second and using `await`, which interfered with COCO-SSD detection, causing false "No Face" flags even when the candidate was clearly visible.
- **Files changed:** `apps/web/src/App.tsx` (gaze check frequency + gate to avoid per-second overhead)
- **Expected result:** "No Face" flag should only trigger when the candidate is actually not visible, not due to face-api interference. Looking-away alert will have ~2-3 second latency (instead of instant).
- **Deploy:** Upload `apps/web/dist/` → `/home/sites/360poc/` only. Hard-refresh on phone.

## v3.1 — 2026-06-05 — Camera angle check + looking-away alert (hotfix)
- **What changed:**
  1. **Message clarity** — angle warning now says "Move the phone camera to a different position. Don't keep it on the same angle as the laptop."
  2. **Stricter angle threshold** — increased from 0.15 to 0.25 to require the phone be more clearly offset from the laptop, not just placed beside it.
  3. **Phone alert** — verified socket handler and styling for the looking-away banner on secondary device (fixed top bar, high z-index).
- **Files changed:** `apps/web/src/App.tsx` (message + threshold)
- **Deploy:** Upload `apps/web/dist/` → `/home/sites/360poc/` only. No server restart needed.

## v3 — 2026-06-05 — Camera angle check + looking-away alert
- **What & why:** Two new exam-integrity features using face pose estimation (`@vladmandic/face-api` TinyFaceDetector + 68-landmark tiny model, ~270 KB self-hosted):
  1. **Camera angle check** — during the `front_cam` face-check phase, detects if the secondary camera is placed at the same angle as the laptop. If the secondary face is too frontal (|yaw| < 0.15), a blocking warning appears and the `front_cam → ready` transition is held. On the `ready` (Take Exam) page, if still failing, a soft warning shows but the button is enabled.
  2. **Looking-away alert** — during the exam, checks the primary camera's head yaw every second. If the candidate looks away (|yaw| > 0.25) for 2+ consecutive seconds: alert fires on the primary screen, on the secondary phone (fixed top banner "Face the laptop"), and on the proctor dashboard. No counter, no session close — purely informational.
- **Thresholds:** All tunable constants (`ANGLE_DIFF_THRESHOLD`, `LOOKING_AWAY_YAW_THRESHOLD`, `LOOKING_AWAY_STREAK`) in `apps/web/src/App.tsx`.
- **Files changed:**
  - `packages/shared/src/events.ts` — new `SESSION_LOOKING_AWAY` event.
  - `packages/shared/src/types.ts` — new `LookingAwayPayload` type.
  - `server/src/sockets/index.ts` — relay `SESSION_LOOKING_AWAY` to session room + proctors.
  - `apps/proctor/src/App.tsx` — handle `SESSION_LOOKING_AWAY` as a live AI alert.
  - `apps/web/package.json` — added `@vladmandic/face-api` v1.7.15.
  - `apps/web/public/models/face_api/` — 4 model weight files (~270 KB).
  - `apps/web/src/App.tsx` — `computeYaw()` helper; constants; `faceApiRef`, `angleOkRef`, `lookingAwayStreakRef`, `lookingAwayActiveRef` refs; `angleOk`, `lookingAway` state; face-api model loading; angle-check in detection Step 3; looking-away detection in Step 4; angle warning + looking-away banner UI (PrimaryView); `lookingAway` state + socket handler + banner UI (SecondaryView).
  - `apps/web/src/styles.css` — `.angle-warning`, `.angle-banner`, `.looking-away-banner`, `.looking-away-banner--secondary` styles.
- **Backup:** `backups/2026-06-05_v3_angle-gaze/`
- **Revert:** copy files from `backups/2026-06-05_v3_angle-gaze/` back over the originals; remove `apps/web/public/models/face_api/`; remove `@vladmandic/face-api` from `apps/web/package.json`; run `npm install` + build all three; redeploy all three.

## v2 — 2026-06-05 — PWA-enforced landing page + browser block
- **What & why:** The secondary device must now run as an installed PWA (standalone mode).
  Opening the app in any phone browser — even with a valid `?sid&tok` session URL — shows
  an "Install required" screen with OS-specific instructions and blocks pairing entirely.
  A dedicated landing page at `/360poc/join/` is available for candidates to install the app
  before the exam. If the landing page is opened from within the installed PWA, it
  auto-redirects to the main app. Goal: prevent candidates from using the phone browser
  freely during the exam.
- **Files changed:**
  - `apps/web/public/join/index.html` (new) — static landing page at `/360poc/join/`.
  - `apps/web/src/App.tsx` — `InstallGuide` component; `isStandalone` check in
    `SecondaryView`; all pairing/scanner blocks gated on `isStandalone`.
  - `apps/web/src/styles.css` — `.install-guide`, `.install-steps`, `.install-num`,
    `.install-icon`, `.install-link` styles for the in-app install guide.
- **Backup:** `backups/2026-06-05_v2_pwa-guard/`
- **Revert:** copy `apps/web/src/App.tsx`, `apps/web/src/styles.css` from
  `backups/2026-06-05_v2_pwa-guard/` back over the originals; delete
  `apps/web/public/join/` (and `apps/web/dist/join/`); run `npm run build` in `apps/web`;
  redeploy `apps/web/dist/` → `/home/sites/360poc/`.

## v1 — 2026-06-05 — In-PWA QR scanner (no external camera app)
- **What & why:** The candidate's phone can now scan the pairing QR **inside the PWA**
  using its rear camera, instead of the old round-trip (native camera app → browser
  redirect → PWA). Backward compatible: opening the app with `?sid&tok` in the URL still
  pairs directly. Also added project docs (`architecture.md`) and this backup/changelog system.
- **Files changed:**
  - `architecture.md` (new) — project objective + architecture reference.
  - `changes.md` (new) — this changelog + versioning convention.
  - `backups/` (new) — snapshot folder; v1 snapshot under `2026-06-05_v1_qr-in-pwa/`.
  - `apps/web/package.json` — added `jsqr` dependency.
  - `apps/web/src/App.tsx` — `SecondaryView`: `pairParams` state, socket effect gated on
    `pairParams`, new `QrScanGate` component + render gate when no token is present.
  - `apps/web/src/styles.css` — `.qr-frame` scanner overlay + helper text.
- **Backup:** `backups/2026-06-05_v1_qr-in-pwa/`
- **Revert:** copy `apps/web/src/App.tsx`, `apps/web/src/styles.css`, `apps/web/package.json`
  from `backups/2026-06-05_v1_qr-in-pwa/` back over the originals, run `npm install` then
  `npm run build` in `apps/web`, redeploy `apps/web/dist/` → `/home/sites/360poc/`.
  (Removing `jsqr` from node_modules is optional — reverting package.json is enough.)
