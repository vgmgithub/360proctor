# ROOM_SCAN.md — 360° Room Scan Workflow

> Reviewed and **hardened at v3.5.40** (`room-scan-hardening`). Phone capture/gates: `apps/web/src/App.tsx` SecondaryView `startScanInternal`. Primary detection: `apps/web/src/hooks/useDetectionLoop.ts` (300 ms scan loop). Aggregation: `App.tsx` `processing` effect. Pure algorithms: `apps/web/src/lib/detection.ts` (`updateScreenTracks`, `signatureDistance`, `clusterHeadingCounts`), `lib/media.ts` (`frameSignature`). Companions: [AI_PIPELINE.md](AI_PIPELINE.md), [EVENT_FLOW.md](EVENT_FLOW.md), [PROJECT_REVIEW.md](PROJECT_REVIEW.md).
> **Classification: ✅ Stable** (was ⚠ at v3.5.39 — the three open requirements S-2/S-3/S-4 were closed or substantially closed in v3.5.40; residual limits documented in §8).

---

## 1. Purpose

Before the exam, the candidate slowly pans the phone through a full turn of the room. The system must confirm: a genuine 360° sweep occurred (not faked), the candidate stayed seated on the laptop camera, the exam laptop itself was shown, and no extra screens/people/devices are present.

## 2. Root-Cause Findings (v3.5.40 review — the two questions this hardening answered)

**Q1 — Why was another laptop appearing later in the scan treated as the original laptop?**
Screen identity was *heading-position only*:
1. **Sensor-less scans skipped cross-frame identity entirely and silently** (old aggregation just logged "no heading data — skipped"). iOS denies the orientation sensor unless the permission gesture succeeds; on those scans, only Layer 1 (two screens *simultaneously in one frame*) could ever fire — a second laptop appearing later, never sharing a frame with the first, was merged into "the laptop."
2. Even with the sensor, two laptops within the 70° cluster radius (`HEADING_CLUSTER_DEG`, widened in v3.5.27 to stop single-screen splitting) fell into one cluster.
3. No bbox/feature/appearance tracking existed — nothing followed *which* physical screen was being seen.

**Fix:** Layer 3 screen object tracker (§5.3) — cross-frame identity via bbox continuity + heading, independent of the sensor.

**Q2 — Why could the IMU incorrectly approve scans?**
The rotation gate **accumulated Σ|Δheading|** across sensor events. Consequences (all reproduced in the v3.5.40 regression tests):
1. Wiggling the phone ±20° for 10 s sums to **~787°** — sails past the 270° gate with ~40° of actual room coverage.
2. Plain sensor jitter accumulates the same way.
3. Rotating in place pointed at the ceiling passes rotation **and** the pixel-motion gate (the image changes), with zero room shown — no scene-content check existed.
(The constant's own comment specified "10° bins"; the implementation had diverged from its spec.)

**Fix:** unique heading-bin coverage (§3) + primary-side scene-diversity check (§5.4).

## 3. Phone-Side Pass Gates (`startScanInternal`)

| Gate | Rule | Defends against |
|---|---|---|
| **Motion** | avg pixel-change > `SCAN_MOTION_THRESHOLD` (0.30) across 2 s samples | camera never moved |
| **Rotation coverage** *(fixed v3.5.40)* | **distinct heading bins visited** × `SCAN_HEADING_BIN_DEG` (10°) ≥ `SCAN_MIN_ROTATION_DEG` (270°), when sensor data exists | wiggle/oscillation, sensor jitter, partial turns — revisiting a bin adds nothing |
| Retry messaging | "Panning not done" (motion) vs "Full turn not completed" (rotation) | — |

Sensor permission is requested on the **tap** gesture (`ready_to_scan` state exists solely for this iOS 13+ requirement). No sensor data ⇒ rotation gate skipped (motion-only) — but the scan is then still covered by scene-diversity (§5.4) and the sensor-less tracker (§5.3).

## 4. Review Checklist Coverage (v3.5.40)

| Area | Mechanism |
|---|---|
| Candidate Detection | presence aggregate + live left-seat streak w/ evidence frame (§5.1) |
| Laptop Detection | **required-visibility check** — scan fails if the exam laptop never appears (§5.5) |
| Multiple Laptop Detection | Layer 1 simultaneous + Layer 2 heading clusters + **Layer 3 tracker** (§5.2–5.3) |
| Room Coverage Validation | IMU bins (§3) + scene diversity (§5.4) |
| IMU Validation | unique-bin coverage, oscillation/jitter-immune (§3) |
| Scene Diversity | grayscale keyframe signatures, min-distinct-scenes gate (§5.4) |
| Feature Tracking | lightweight proxy = scene signatures + bbox continuity; full optical flow deliberately out of scope for the TF.js PoC (documented decision, §8) |
| Object Tracking | `updateScreenTracks` cross-frame screen identity (§5.3) |

## 5. Primary-Side Detection & Aggregation

### 5.1 Candidate presence (unchanged from v3.5.31)
Presence @0.45 per 300 ms tick → aggregate "No candidate visible" + live left-seat streak (≥10 samples ≈ 3 s ⇒ evidence frame + "Left the seat" issue).

### 5.2 Screens — Layers 1 & 2 (unchanged behavior)
- **Layer 1 (simultaneous):** de-duplicated screen count ≥2 in a frame → threat (persistence-filtered ≥2 cycles).
- **Layer 2 (position, sensor mode):** heading-tagged sightings → `clusterHeadingCounts` (70°, ≥3 hits per solid cluster); ≥2 solid clusters ⇒ "screens at multiple positions". Dwell/flicker-immune; still the hard decider when the sensor streams.

### 5.3 Screens — Layer 3 object tracker *(new v3.5.40)*
`updateScreenTracks` (pure, unit-tested) maintains cross-frame screen identities every tick, fed by `distinctObjectBoxes` (same 0.65 floor + merge rules as Layer 1, so all layers describe the same objects):

- **Same track ⇔** bbox IoU ≥ 0.15 **only across ≤ 2 ticks** (stale boxes must not capture a new screen at a similar frame position — this recency gate was added after the regression tests caught exactly that flaw) and never against an explicit heading contradiction (>45°); **or** heading within 30° (sensor mode — also re-merges the legitimate 360° wrap revisit of the first screen).
- **New track ⇔** no association **and**: first screen ever, ≥2 de-duplicated screens in this frame, heading ≥45° from every track (sensor), or a real disappearance gap ≥5 ticks ≈ 1.5 s (sensor-less). Anything else is glued to the most recent track (flicker/fast-pan can't fragment one screen). One detection per track per tick — simultaneous screens can never merge.
- Per-track best-confidence **evidence frame** captured.

**Verdict use:** with the sensor, Layer 2 remains the decider (unchanged working behavior). **Sensor-less** — previously the silent hole — solid tracks (≥3 hits) are counted, excluding non-first tracks born in the final ~1.5 s (`SCREEN_TRACK_WRAP_TAIL_TICKS` — a full-circle pan legitimately re-sees the first screen at the end); **≥2 counted tracks ⇒ "Screen detected at N separate moments — possible extra device (review)"** with per-track evidence frames. Marked *(review)* deliberately: without absolute headings this is strong-but-not-certain, so the examiner gets frames rather than the system silently missing it (the pre-v3.5.40 behavior).

### 5.4 Scene diversity *(new v3.5.40)*
Every tick the room feed is reduced to a 16×12 grayscale signature (`frameSignature`); a frame differing from **every** kept keyframe by > 0.07 mean-luminance distance becomes a new keyframe. At aggregation: sampled ≥15 ticks but < `SCAN_MIN_DISTINCT_SCENES` (5) keyframes ⇒ **"Room not adequately shown"** issue with pan-at-room-level advice. This is the vision-side defense the IMU cannot provide: ceiling sweeps and in-place spins at one wall produce 1–2 keyframes; a real room pan produces many. Thresholds deliberately forgiving (sparse-room false-fails are worse than lazy-scan misses; retry flow exists either way).

### 5.5 Laptop-visibility requirement *(new v3.5.40 — REQ S-2)*
Every tick, screens counted at a **lenient** 0.5 floor; at aggregation, if the loop genuinely sampled (≥15 ticks + ≥1 scene keyframe) but screens appeared in < 2 ticks ⇒ **"Exam laptop was not visible in the room scan"** (fail + retry with specific advice). Exactly one laptop seen at one position remains the good case.

### 5.6 Aggregation order (`processing` effect)
persistence filter → dedup/peak → screens (Layer 1 → Layer 2 *or* sensor-less Layer 3) → no-candidate → left-seat → **laptop-missing** → **scene-diversity** → `scanOk` / `scanIssues`.

## 6. Reliability / Recovery (unchanged)
Primary 45 s scan-stuck auto-reset + Cancel; phone 30 s upload-stall card; blob via HTTP for weak-network reliability (v3.5.4).

## 7. Requirements Traceability (updates PROJECT_REVIEW §14)

| Req | v3.5.39 | v3.5.40 |
|---|---|---|
| S-1 candidate visible throughout | ✅ | ✅ unchanged |
| S-2 laptop must be seen ≥ once, else fail | ❌ | **✅ implemented** (§5.5) |
| S-3 later second laptop ≠ the first | ⚠ silent sensor-less miss | **✅ tracker closes the sensor-less hole** (soft "review" verdict, evidence frames); sensor mode unchanged-hard. Residual: two screens <30° apart merge (§8) |
| S-4 fuse IMU + scene diversity + coverage, don't trust IMU alone | ⚠ IMU sum + motion | **✅ substantially** — bins coverage + pixel motion + scene-diversity keyframes + tracker; full optical-flow/feature-tracking remains a documented non-goal for the TF.js PoC (§8) |

## 8. Residual Limits (honest boundaries)
- Two screens within ~30° of pan heading still merge in sensor mode (single-cluster / same-track); Layer 1 catches them if ever co-framed.
- Sensor-less second-screen verdict is *review-grade* by design (wrap-tail ambiguity); it surfaces evidence instead of hard-failing.
- Scene-diversity thresholds are tunables (`SCAN_SCENE_*`) — first real-device pilot should confirm the 0.07 / 5-scene defaults across lighting conditions.
- Dense optical flow / feature tracking: intentionally not implemented client-side (cost ≫ benefit on TF.js CPU/WebGL budget alongside COCO+face-api); host-app upgrade path if ever needed.

## 9. Regression Testing (v3.5.40)
- **Builds:** `@360/shared`, `server`, `@360/web` all type-check + build clean.
- **Scope proof:** zero v3.5.40 changes inside the 1 Hz exam loop (`runDetectTick`); changed files limited to scan paths (`App.tsx` scan regions, `useDetectionLoop` scan loop, `lib/constants|detection|media|messages`); server/shared/proctor untouched. `distinctObjectCount` refactor is pure delegation (identical outputs) — exam-loop callers unaffected.
- **Logic suite (26 assertions, all passing):** IMU bins (wiggle ±20° fails at ≤50° where the old Σ|Δ| summed 787° and passed; 360°/270° pass; 180°/jitter fail; 0°-wrap correct), `angularDiff` edge cases, tracker scenarios (panning laptop = 1 track; sensor-less later second laptop after gap = 2 tracks; flicker glued; sensor wrap-revisit = 1 track; 90°-separated = 2 tracks — *this test caught and drove the IoU-recency fix*; 25°-apart merge documented; simultaneous pair never merges), scene signatures (uniform/ceiling drift stays 1 keyframe; real room views produce new keyframes).
- **Pending device verification:** thresholds (`0.07` scene distance, 5 scenes, wrap-tail 1.5 s) on a real phone pan across lighting conditions — algorithms are logic-verified, tunables are pilot-verified.

## 10. Key Constants (v3.5.40)
`SCAN_DURATION 10s` · `SCAN_MOTION_THRESHOLD 0.30` · `SCAN_FRAME_SAMPLE_MS 2000` · `SCAN_DETECT_INTERVAL_MS 300` · `SCAN_MIN_ROTATION_DEG 270` · **`SCAN_HEADING_BIN_DEG 10`** · `SCAN_ABSENT_STREAK_SAMPLES 10` · `SCAN_MIN_THREAT_FRAMES 2` · `SCAN_PERSON_PRESENCE_SCORE 0.45` · `SCAN_THREAT_MIN_SCORE {person .65, cell phone .55, screens .60}` · `HEADING_CLUSTER_DEG 70` · `HEADING_MIN_CLUSTER_HITS 3` · **`SCAN_SCENE_GRID 16×12` · `SCAN_SCENE_KEYFRAME_DIST 0.07` · `SCAN_MIN_DISTINCT_SCENES 5` · `SCAN_SCENE_MIN_SAMPLES 15` · `SCAN_LAPTOP_SEEN_MIN_SCORE 0.5` / `_MIN_FRAMES 2` · `SCREEN_TRACK_IOU 0.15` / `_IOU_MAX_GAP 2` / `_HEADING_DEG 30` / `_NEW_HEADING_DEG 45` / `_GAP_TICKS 5` / `_MIN_HITS 3` / `_WRAP_TAIL_TICKS 5`**.
