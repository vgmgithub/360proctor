# Detection Spec — shared by web and Android

**Status:** Phase 0 baseline (2026-12-05) · **Source of truth for values:** `apps/web/src/lib/constants.ts` at **v3.5.42**
**Purpose:** one place listing every detection rule and threshold that the Android secondary app must reproduce, so the TypeScript and Kotlin implementations never drift. When a value changes in `constants.ts`, change it here in the same commit, and mirror it in the Kotlin `DetectionSpec` object (Phase 2).

Design rationale lives in `CORE_PRINCIPLES.md`, `ROOM_SCAN.md`, `ANGLE_VALIDATION.md` and `LOOKING_AWAY.md`. This document is the *contract*, not the explanation.

---

## 0. Who runs detection — the important change

| | Web today (PWA secondary) | Android secondary (target) |
|---|---|---|
| Phone camera (room / side view) analysed by | **The laptop**, on the decoded WebRTC copy of the phone stream (COCO-SSD + face-api in the primary's browser) | **The phone itself**, on full-resolution CameraX frames (MediaPipe / ML Kit) |
| Laptop camera analysed by | Laptop | Laptop (unchanged) |
| Phone sends | Video stream, heading (`session:scanHeading`), phone-moved, room-paused, scan blob | Same, **plus** on-device results (flags, scan issues, face/pose data for the angle check) |

**Consequence (decision needed before Phase 2):** when the secondary is Android, the primary must **stop** analysing the phone feed for the signals the phone now owns, or every secondary violation is counted twice. Proposed: `session:join` carries `clientType: "android"`; the server relays it in `session:paired`; the primary skips secondary-feed detection for that session. The primary keeps its own camera analysis unchanged.

The secondary-camera thresholds below were tuned for a **lossy, downscaled WebRTC copy** (`*_SEC` values). On native full-resolution frames, confidences will be higher — expect to re-tune in Phase 6 rather than copy blindly. Values marked **retune** are the likely candidates.

---

## 1. Camera roles (CORE_PRINCIPLES §1)

| | Primary (laptop) | Secondary (phone) |
|---|---|---|
| Watches | the **face** | **presence / room** |
| Signal to trust | face detection / landmarks | person **body** detection |
| Absence means | face not presented to the laptop, sustained | the **whole person** gone, sustained — **never** face-based |
| Looking-away / pose | measured here only | never (a side view is expected to lose the face) |

---

## 2. Exam-phase violations (counted)

All counted flags go to the server via `exam:flag`; the server counter is shared across both cameras per `sessionId + flagType`.

| Flag | Secondary rule | Value(s) | Notes |
|---|---|---|---|
| `no_face` (person absent) | person count = 0 at score ≥ `0.55` for `NO_FACE_SUSTAIN_TICKS` consecutive ticks | 0.55 · **5 ticks** (≈5 s at 1 Hz) | body only, never face |
| `multi_face` | distinct persons > 1 after de-dup, for `MULTI_FACE_SUSTAIN_TICKS_SEC` ticks | min score `0.45` **retune** · merge IoU `0.55` · merge containment `0.80` · **2 ticks** | de-dup = merge any pair with IoU > 0.55 or one box ≥ 80 % inside the other |
| `mobile_detected` | COCO `cell phone` seen | (existing COCO logic) | |
| `laptop_detected` | > 1 laptop/tv/monitor seen | (existing COCO logic) | |

Primary-side equivalents for reference: multi-person min score `0.65`, IoU `0.30`, containment `0.60`, `3` ticks.

**Cross-cutting rules (all flags):**
- **Tick rate:** 1 Hz decision tick. Android may *infer* faster (≈5 fps) but decides on a 1 Hz cadence so sustain counts mean the same thing.
- **Sustain streaks:** a condition must hold for N consecutive ticks before it can count; one clear tick resets the streak.
- **Debounce:** the same flag + source cannot fire again within `EXAM_FLAG_DEBOUNCE_MS` = **10 000 ms** while continuously present; the debounce clears after `FLAG_CLEAR_RESET_TICKS` = **2** consecutive clear ticks.
- **Default thresholds** (termination limits, examiner-overridable): `no_face` 5 · `multi_face` 5 · `mobile_detected` 5 · `laptop_detected` 5 · `tab_switch` 3 · `looking_away` 5 (advisory — never counted today).
- **Frozen feed:** web suppresses secondary violations after `ROOM_STALE_TICKS` = **4** ticks of no new frames. Android equivalent: if CameraX delivers no frame for 4 ticks, suppress secondary flags and emit `session:roomPaused { active: true }`.

---

## 3. Advisories (never counted)

| Signal | Rule | Values |
|---|---|---|
| Phone moved | rotation-vector heading deviates from the exam baseline by > threshold → `session:phoneMoved` | **20°**, debounce **8 000 ms** |
| Room paused | camera not delivering / app not foreground → `session:roomPaused` | — (Android adds counted lockdown flags in Phase 4) |
| Facing phone | phone sees the face more frontally than the laptop for ≥ `FACING_PHONE_MS` | **900 ms**, frontal eye ratio **0.20**, margin **0.05** |
| Looking-away | **primary only** — not implemented on Android | — |

---

## 4. Camera-angle check (face check; advisory gate on "Proceed")

| Constant | Value |
|---|---|
| Metric | `|eyeRatio_primary − eyeRatio_secondary|` > `ANGLE_EYERATIO_GAP` ⇒ different angle (pass) |
| `ANGLE_EYERATIO_GAP` | **0.08** |
| `FRONTAL_EYE_RATIO` | **0.20** (eye span ÷ face-box width) |
| Sample interval / window / min samples | **900 ms** / **5** / **3** |
| No verdict at all → stop blocking | **9 000 ms** |
| Confirmed "same angle" → proceed as unverified | **25 000 ms** |
| After a phone move mid-exam | reset sampler, clear give-up latch, mark unverified (v3.5.41) |

Android note: MediaPipe Face Landmarker gives a real head-pose matrix. Phase 3 may replace eyeRatio with true yaw difference, but the **phone must still send something the primary can compare against its own camera** — the comparison needs both sides. Keep eyeRatio as the wire-level metric until both ends change.

---

## 5. 360° room scan

| Rule | Value |
|---|---|
| Duration | **10 s** |
| Detection sampling | every **300 ms** (≈33 samples) |
| Rotation coverage | distinct **10°** heading bins × 10° ≥ **270°** (oscillation adds nothing) |
| Heading stream to primary | ≈ **8 Hz** `session:scanHeading` |
| Motion fallback (no sensor) | ≥ **30 %** pixels changed; frame sample every 2 000 ms — Android always has the rotation sensor, keep only as a secondary check |
| Threat min confidence | person **0.65** · cell phone **0.55** · laptop **0.60** · tv **0.60** · monitor **0.60** · other **0.60** — **retune** |
| Threat persistence | class seen in ≥ **2** detection cycles |
| Screen clustering by heading | same screen if ≤ **70°** apart; cluster needs ≥ **3** hits |
| Screen tracker | IoU **0.15** over ≤ **2**-tick gap; heading same ≤ **30°**, new ≥ **45°**; sensor-less gap **5** ticks; min hits **3**; wrap tail **5** ticks |
| Scene diversity | **16×12** grayscale signature; new keyframe if mean \|Δluma\| > **0.07**; need ≥ **5** distinct scenes; judged only with ≥ **15** samples |
| Laptop must be seen | score ≥ **0.5** in ≥ **2** frames |
| Candidate absent during scan (primary cam) | **10** consecutive 300 ms samples with no person at ≥ **0.45** |

Result is reported as `session:scanOk` or `session:scanIssues { issues[], frames[] }` (frames = base64 JPEG evidence).

---

## 6. Face check (before exam)

- Both cameras must show exactly one person at score ≥ **0.55**, for `FACE_STREAK_REQ` = **3** consecutive ticks, **and** the angle check must not be a confirmed "same angle" (subject to the timeouts in §4).

---

## 7. Shared test vectors (to add in Phase 2)

Each rule above gets synthetic cases (box lists, heading sequences, signature sequences) stored as JSON under `docs/test-vectors/`. The web logic suite and the Android JUnit suite both run the same files, so a behavioural drift fails CI on whichever side changed.
