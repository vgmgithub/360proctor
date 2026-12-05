# Anti-Cheat Roadmap

Forward-looking plan for hardening the proctoring POC against candidate
circumvention. Versions follow the same `vN` cadence as `changes.md` —
each version is a discrete, revertable deliverable with its own backup folder.

This document is a **plan**, not a changelog. Nothing in it has been
implemented yet. Once a version ships, its detail moves into `changes.md`
and is replaced here with a one-line "shipped" marker.

---

## Baseline — what protects today (v3.3)

The current scan integrity floor:

- **Pixel-diff motion check** (`apps/web/src/App.tsx` — `SCAN_MOTION_THRESHOLD = 0.30`).
  Every 2 s during the 10-s scan, a frame is compared to the previous frame.
  If average pixel change across the window is < 30%, the scan fails with
  "Panning is not done" and the candidate must retry.

**Strength.** Catches the obvious failure: phone held perfectly still.

**Weakness.** Pixel diff measures "did the image change," not "was the room
rotated through." Trivial to defeat:
- Shake the phone in place → pixels change, no rotation needed.
- Wave a hand in front of the lens → pixels change, no rotation needed.
- Pan a small angle very fast → pixels change, room not actually covered.

**Status.** This check **stays** as the minimum-guarantee fallback. v3.4
layers stronger evidence on top; if v3.4 sensors aren't available (older
device, permission denied), the candidate still has to clear v3.3.

---

## v3.4 — sensor-fused room scan verification (NEXT)

### Goal
Verify the candidate physically rotated the phone through the room, not just
shook it or panned a short arc. Combine motion (existing) with **device
orientation** (new) and **tilt range** (new) so the only way to pass is to
actually perform a 360° sweep with up/down coverage.

### Algorithm
During the 10-s scan, sample `DeviceOrientationEvent` at ~10 Hz and track:

1. **Heading coverage (azimuth).** Divide 360° into **12 sectors of 30°**.
   Mark a sector as *visited* if the heading (`alpha` or
   `webkitCompassHeading` on iOS) stays inside it for ≥ 500 ms continuously.
2. **Tilt coverage (pitch).** Track `beta`. Require at least one **up-tilt**
   (`beta > +20°`) and one **down-tilt** (`beta < −20°`) sample during the
   window. Catches ceiling and under-desk inspection.
3. **Shake-in-place detection.** Subscribe to `DeviceMotionEvent`. If
   `acceleration` magnitude variance is high while azimuth variance is low,
   flag as suspicious (someone shaking the phone in place to fake pixel
   motion).

Final pass criteria — **all four** must hold:

```
sectors_visited      ≥ 10 / 12       (allows missing 60° for tight rooms)
has_up_tilt          == true
has_down_tilt        == true
pixel_motion_avg     ≥ 0.30          (existing v3.3 check, unchanged)
shake_in_place       == false
```

Any failure → existing retry flow with a specific reason in the error UI
("missed left wall", "didn't tilt down", "looks like you were shaking the
phone").

### Files changed
| Path | Change |
|---|---|
| `apps/web/src/App.tsx` | New `useOrientationCoverage()` hook (returns `{ sectors, tilt, suspicious }`). Modify `startScanInternal()` to await orientation permission, attach listeners, gate `rec.onstop` verdict on composite check. Add `CompassDial` component for live UI. |
| `apps/web/src/styles.css` | `.compass-dial`, `.compass-dial__sector`, `.compass-dial__sector--lit` styles. |
| `packages/shared/src/types.ts` | Extend `RoomScanPayload` with `coverage: { sectorsVisited: number[]; tiltMin: number; tiltMax: number; sensorsAvailable: boolean }`. |
| `server/src/sockets/index.ts` | Persist `coverage` in the `room_scan_complete` event payload. No new tables. |
| `apps/proctor/src/App.tsx` | In the detail modal, render a small coverage summary near the scan video ("Coverage: 11/12 · tilt −34°…+28° · sensors: yes"). |

### Permission flow (especially iOS)
iOS 13+ requires a **user-gesture-triggered** call to
`DeviceOrientationEvent.requestPermission()`. The existing "Start scan"
button on the secondary device is already user-initiated — we hook the
permission request to that handler. If denied, we fall back to v3.3
(pixel-motion only) and tag the scan payload `sensorsAvailable: false`
so the proctor can see it.

Android Chrome generally needs no explicit prompt for
`DeviceOrientationEvent` (already governed by permissions-policy in a
top-level standalone PWA).

### Fallback for sensor-less / permission-denied devices
- If `event.alpha === null` on first sample → device has no magnetometer.
  Soft-pass with v3.3 only, mark `sensorsAvailable: false`.
- If iOS permission denied → same path.
- If the sensor stream stops mid-scan → freeze the partial coverage map,
  judge on what we have, mark as `partial: true`.

Proctor dashboard surfaces these states so a flagged scan can be reviewed
manually rather than auto-failing innocent candidates on cheap hardware.

### UI changes (secondary device)
During the 10-s scan, overlay a **live compass dial** showing the 12
sectors. Each sector lights up green as it's marked visited. Below the
dial, two small tilt indicators (▲ / ▼) flip on when up-tilt / down-tilt
samples are seen. Gives the candidate immediate "what's missing" feedback
instead of just "pan slowly."

### Proctor dashboard impact
Detail modal's existing scan section gains one line:

```
Coverage: 11/12 sectors · tilt −34°…+28° · motion 42% · sensors ✓
```

Failed scans (any of the criteria) show the missing pieces in red.

### Testing plan
1. Real device (Android phone, iOS phone): perform a clean 360° rotation
   with tilt → pass.
2. Hold phone still → fail with "no motion."
3. Shake phone in place without rotating → fail with "looks like shaking."
4. Pan only 180° → fail with "missed sectors."
5. Pan 360° but no tilt → fail with "no up-tilt."
6. iOS permission deny → fall through to v3.3, mark sensors unavailable.
7. Desktop browser running secondary mode via `?role=secondary` → no
   orientation events, sensorsAvailable: false, falls through to v3.3 (this
   keeps your office-laptop debug path working).

### Risks
| Risk | Mitigation |
|---|---|
| iOS permission UX friction | Permission request is on the same button the user already taps. Single extra prompt. |
| Indoor magnetometer drift (±10–20°) | 30° sectors absorb the drift. Don't make them smaller. |
| Cheap Android without magnetometer | Detected at first sample; fall through to v3.3. |
| Candidate finds a way to spoof orientation API | Not realistic in a normal browser. Would require a tampered browser build, which is out of scope for "candidate uses their own phone." |

### Backup folder
`backups/<YYYY-MM-DD>_v3.4_sensor-scan/` (created before edits, holding
the pre-change copies of every file in the table above).

### Effort
Half a day of focused work. ~200 LOC in `App.tsx`, ~50 LOC in styles, ~10
LOC shared types, ~5 LOC in server (just widening the payload), ~10 LOC
in proctor dashboard.

---

## v4.0 — door detection + secondary-camera placement validation

**Major rev. Depends on v3.4 (uses its compass headings).** This is a
substantial change — new ML model, new candidate-flow step, new during-
exam check — so it gets a major version bump rather than a v3.x dot.

### Goal
After the 360° scan, automatically count doors in the room and use their
detected position to guide the candidate to place the secondary phone so
it captures **both the candidate and the door(s) in the same frame**.
During the exam, continuously verify the door stays in frame — if the
phone gets moved or knocked over so the door is no longer visible, raise
a flag for the proctor.

### Why this is high-leverage
Any third-party entering the room mid-exam is captured on the secondary
recording, with timestamp. Anyone trying to defeat this has to either
move the phone (which we detect) or somehow enter without using a door.

### The hard prerequisite: door detection model
COCO-SSD does not have a "door" class. **Cannot reuse the existing model.**
We need to add a dedicated door detector.

**Plan:**
1. Source: a community YOLOv8 door detector from Roboflow Universe
   (multiple options, ~5-15 MB).
2. Convert to TF.js via `tensorflowjs_converter`.
3. Self-host at `apps/web/public/models/door/` (matches the COCO-SSD
   self-hosted pattern). No CDN.
4. Wrap behind a `DoorDetector` interface so it can be swapped for a
   custom-trained model later, or moved to the v3.12 Python server.

**Expected accuracy: 70-85%** in real-world rooms (vs. clean lab footage).
False positives from wardrobes, mirrors, full-length cabinets, decorative
panels are unavoidable with off-the-shelf models. Plan for a manual-
confirm UI step so a misdetection doesn't block the candidate.

### Algorithm — scan phase
During the 10-s scan (concurrent with v3.4's coverage tracking):

1. Sample every 500 ms: run door detector on the current frame.
2. For each detection above confidence 0.6, record
   `{ heading: alpha_at_that_moment, bbox, confidence }`.
3. After scan: dedupe by angular proximity (detections within 15° of
   each other = same door). Keep the highest-confidence representative.
4. Emit `doors: [{ heading, confidence }, ...]` in the room scan payload.

### Algorithm — candidate flow after scan
Branch on `doors.length`:

| Count | Behaviour |
|---|---|
| **0** | "We didn't detect a door in the room. Please rescan — every exam room must have a visible exit." (Block.) Manual-override button available, logged as `door_count_overridden`. |
| **1** | Ideal path → proceed to placement guidance. Mark door as `entry`. |
| **2+** | "Multiple doors detected. Please close/lock all but one and rescan." (Block.) Manual-override available, logged. |

### Algorithm — placement guidance
After 1 door confirmed:

1. Show top-down compass diagram on the **primary** screen:
   - Candidate's position at centre (the spot they scanned from).
   - Door arc at the detected heading.
   - Suggested phone placement: a position that gives the phone a line of
     sight to both door + candidate. Compute as the heading 90° to one
     side of the candidate-door axis, distance "2 metres back."
2. Verbal instructions on the **secondary** screen:
   "Walk over here ⇨ point phone toward you and the door ⇨ tap Confirm
   Placement."

### Algorithm — placement validation
On the secondary device, when candidate taps "Confirm Placement":

1. Capture current secondary camera frame.
2. Run **both** face-api (face presence) AND door detector.
3. Both must succeed in the same frame:
   - face_detected == true AND
   - door_detected == true (confidence ≥ 0.5)
4. If both → green checkmark, transition to existing `front_cam` /
   face-check phase. The door's `bbox` is stored as the expected
   reference position.
5. If either missing → red X, "Adjust the phone so I can see [your face
   / the door] — both must be visible." Allow up to 5 retries before
   blocking with manual-confirm path.

### Algorithm — during-exam monitoring
A new background check on the secondary camera every 10 s:

1. Run door detector on the current secondary frame.
2. If door not detected → start a "door missing" timer.
3. If door missing for > 2 minutes continuously → emit new exam flag
   `door_obscured` (threshold 3 — three drops = serious).
4. If door re-detected → reset the timer (don't penalise transient
   misses from lighting changes).

### New exam flag

| Flag | Trigger | Threshold | Icon |
|---|---|---|---|
| `door_obscured` | Door not visible in secondary cam for > 2 min | 3 | 🚪 |

### Files changed
| Path | Change |
|---|---|
| `apps/web/public/models/door/` | New folder. YOLOv8 door model converted to TF.js. ~5-15 MB. |
| `apps/web/src/lib/doorDetector.ts` | New file. `DoorDetector` interface + TF.js implementation. Swappable later. |
| `apps/web/src/App.tsx` | (1) Scan-phase door collection during `startScanInternal()`. (2) New step `placement` between `processing` and `front_cam`. (3) `PlacementDiagram` component (top-down compass). (4) Placement validation handler. (5) During-exam door check in detection loop. (6) New `door_obscured` flag wiring. |
| `apps/web/src/styles.css` | `.placement-diagram`, `.placement-instruction`, etc. |
| `packages/shared/src/types.ts` | Extend `RoomScanPayload.coverage` with `doors: { heading; confidence }[]`. New `door_obscured` in `ExamFlagType`. |
| `server/src/sockets/index.ts` | Accept new flag type; otherwise no logic change (existing flag pipeline handles it). |
| `server/src/db/models/SessionFlag.ts` | Add `'door_obscured'` to the ENUM. |
| `apps/proctor/src/App.tsx` | Render doors + placement validation result in detail modal. New flag tile for `door_obscured`. Event icon 🚪 for door-related events. |
| `changes.md` | New v4.0 entry. |
| `architecture.md` | Update "Stack" + "State flows" sections to mention door detector and placement step. |

### Step bar update (primary)
Existing: `Pair Mobile → 360° Scan → AI Check → Face Check → Take Exam`

After v4.0: `Pair Mobile → 360° Scan → AI Check → Place Phone → Face Check → Take Exam`

New step "Place Phone" between AI Check and Face Check.

### Practical constraints — be honest about these
| Constraint | Mitigation |
|---|---|
| Detector false positives (mirrors, wardrobes) | Manual-confirm fallback. Log all overrides for proctor review. |
| Open doors are hard to detect (~50% accuracy) | Add explicit instruction "please close all doors before scanning." |
| Multi-door rooms (hostels, shared flats) | Block by default. Allow manual override (logged). Long term: support 2-door rooms with two phones — out of scope for POC. |
| Door behind candidate's chair | Add a "sit with back to a wall, door to your side" instruction up front. |
| Phone-bump false positives during exam | Use 2-minute continuous-miss threshold (not instant). Three door-missing events before terminating. |
| Model size on cellular data | First load ~10MB. Service worker caches it after first install. PWA install flow already preloads models. |

### Backup folder
`backups/<YYYY-MM-DD>_v4.0_door-detection/`

### Effort
1.5 to 2 days of focused work. Breakdown:
- Model sourcing + TF.js conversion + hosting: half day
- Detector integration + scan-phase logic: half day
- Placement diagram + validation flow: half day
- During-exam monitoring + new flag wiring + proctor UI: half day

### Risks specific to v4.0
- **Model accuracy is the project risk.** If a community model only hits
  60% in real rooms, the manual-override path becomes the common path
  and the feature loses anti-cheat value. Mitigation: pilot with 10-20
  real rooms before declaring this done; if accuracy is too low, plan
  a custom training pass (extra 2-3 days).
- **Candidate UX friction.** Adding a placement step lengthens the
  pre-exam flow by ~1 minute. Worth it but flag it for the demo.

---

## v3.5+ — anti-cheat backlog (pick from this menu)

Sketched only. Each is a follow-up version with its own plan when you
greenlight it. Listed roughly in order of leverage vs. effort.

### v3.5 — Tab / window blur detection
Listen for `visibilitychange`, `blur`, `focus` on the primary exam window.
Any blur during exam phase → emit a new exam flag `tab_switch` with
threshold 3 (lower than the others — tab switching is unambiguously
intentional). Cost: trivial. Forces candidate to stay on the exam tab.

### v3.6 — Fullscreen-exit detection + auto re-prompt
On `Take Exam`, call `requestFullscreen()` on the primary window. Listen
for `fullscreenchange` — if the user exits, show a blocking modal
("Return to fullscreen to continue") and pause the exam timer (when the
timer exists). Combined with v3.5, closes the window-switching loophole
almost entirely.

### v3.7 — Audio monitoring (talking / multiple voices)
Use `Web Audio API` `AnalyserNode` on the candidate's microphone (already
denied for video, would need a fresh permission). RMS over a moving
window → flag if persistent voice-band energy. Cost: medium (needs a new
permission, runs continuously, can false-positive on ambient noise).
Recommend only if interviewer-style audio cheating is a real concern.

### v3.8 — Identity / face-match against reference photo
Capture a candidate's face on session start (or pull from your IBT app's
existing candidate record). Each exam-phase face-api detection compares
the embedding against the reference. Mismatch → flag `face_mismatch`.
Cost: medium-high (need an embedding-capable face-api model, ~1 MB extra
weight). Highest leverage anti-impersonation check we don't have today.

### v3.9 — Browser shortcut / dev-tools blocking
Capture `Ctrl+C`, `Ctrl+V`, `Ctrl+T`, `F12`, right-click, etc. on the
primary window. Block + flag. Effectiveness is partial (a determined user
can still alt-tab or use OS-level keys), but raises the friction floor.
Cost: trivial. Worth it as a deterrent.

### v3.10 — Network anomaly / VPN heuristics (server-side)
Server logs the candidate's IP geolocation and ISP at session start. Flag
if the IP appears in a known VPN/datacentre range (free lists available),
or if the geolocation doesn't match the candidate's recorded address.
Cost: low-medium. Catches third-party-takes-test-from-elsewhere.

### v3.11 — Secondary-camera body-pose check
Use a pose model (PoseNet / MoveNet, ~3 MB) on the secondary camera feed
during the exam. Flag if the candidate's pose suggests they're holding a
phone, looking at a second screen out of frame, or another person is
visible. Cost: high (new model, runs continuously on phone CPU). Defer
until the basics ship.

### v3.12 — Server-side AI (Python migration)
The original plan's eventual destination. Move COCO-SSD + face-api off
the browser onto a Python service (matches your existing IBT AI/ML
stack). Tamper-resistant (candidate can't disable client-side JS) and
allows heavier models. Cost: high (new service, new infra). Right move
long-term; not urgent for the POC.

---

## How a version actually ships

For each version we agree to build:

1. I write a fully-specified plan modeled on the v3.4 detail above (if
   you don't already see one here).
2. You approve the plan.
3. I copy the affected files into `backups/<date>_v<N>_<slug>/` first.
4. I make the edits.
5. I add the entry to `changes.md` (matching their template).
6. I replace the version's detail in this file with a one-line shipped marker.
7. You build + redeploy per the version's "Deploy" line.

This keeps `changes.md` historical, this file forward-looking, and every
change still revertable.
