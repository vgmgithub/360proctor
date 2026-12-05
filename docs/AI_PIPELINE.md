# AI_PIPELINE.md — Models, Inference Loops & Detection Logic

> Reviewed at **v3.5.39**. Engine: `apps/web/src/hooks/useDetectionLoop.ts`. Pure math: `apps/web/src/lib/detection.ts`. All tunables: `apps/web/src/lib/constants.ts`. Companions: [ROOM_SCAN.md](ROOM_SCAN.md), [ANGLE_VALIDATION.md](ANGLE_VALIDATION.md), [VIOLATION_FRAMEWORK.md](VIOLATION_FRAMEWORK.md).

**Placement principle:** every model runs on the **primary (laptop)** — including against the phone's WebRTC feed. The phone contributes video + IMU only.

---

## 1. Models

| Model | Purpose | Size | Source |
|---|---|---|---|
| COCO-SSD `lite_mobilenet_v2` (TF.js, fp32 unquantized shards) | object detection: `person`, `cell phone`, `laptop`, `tv`, `monitor` | ~17.7 MB | self-hosted `/360poc/models/ssd/` |
| face-api `tinyFaceDetector` + `faceLandmark68TinyNet` | face box + 68 landmarks → yaw/pitch/eyeRatio/frontal | ~0.27 MB | self-hosted `/360poc/models/face_api/` |

**Loading:** gated by `webrtcActiveState`; `tf.ready()` → COCO → face-api; **30 s timeout** and load-failure both surface a visible `aiLoadError` retry card (timeout cleared on success *and* failure paths). Cold start ≈ 18 MB (quantizing COCO ≈ 3× reduction — improvement item).

## 2. Loop Architecture

```
                    ┌────────────── useDetectionLoop (one effect, keyed on webrtcActiveState) ─────────────┐
 1 Hz runDetectTick │ busy-guard detectBusyRef; SKIPPED entirely while state==='scanning'                   │
   1. frozen-feed check (getStats framesDecoded)                                                            │
   2. COCO detect(primary) + detect(secondary) + box overlays                                               │
   3. [debug only] dual face-api pose publish                                                               │
   4. Step 3  face-check + angle vote        (front_cam | ready | exam)                                     │
   5. Step 3.5 secondary guidance emit       (change-triggered faceAlert)                                   │
   6. Step 4  exam flags + looking-away      (exam only)                                                    │
 300 ms scan loop   │ busy-guard scanBusyRef; runs ONLY while state==='scanning'  → see ROOM_SCAN.md        │
                    └───────────────────────────────────────────────────────────────────────────────────────┘
```

Busy guards make both loops **self-throttling**: a slow inference skips the next tick instead of overlapping (prevents ref races + tensor leaks; v3.5.28).

## 3. CV Primitives (`lib/detection.ts`)

- **`readFacePose(res) → {yaw, pitch, eyeRatio, frontal}`**
  - `eyeRatio` = inter-eye span ÷ face-box width — the robust frontal/profile signal (does **not** collapse on profiles like raw yaw does). `frontal ⇔ eyeRatio ≥ 0.20`.
  - `pitch` = nose-tip below eye-line ÷ box height. **Empirically corrected v3.5.34: pitch HIGH = looking DOWN, LOW = UP** (real-device testing inverted the original theory; debug-panel hint matches).
- **`distinctObjectCount / distinctPersonCount / distinctScreenCount`** — greedy largest-first merge by IoU/containment; kills COCO double-boxing (raised arm; one screen labeled both laptop+tv).
- **`clusterHeadingCounts`** — 1-D circular clustering of pan headings (70° gap, wrap-around merge); position-based screen separation immune to dwell/flicker.
- **`getFrameDifference`** — % changed pixels (RGB Δ>30) for scan motion gate.

## 4. Threshold Reference (why two columns: the phone feed is WebRTC-compressed + wide-angle)

| Check | Primary (laptop cam) | Secondary (room cam) |
|---|---|---|
| Presence (`person`) | 0.55 | 0.55 |
| Multi-person floor / IoU / contain | 0.65 / 0.30 / 0.60 | **0.45 / 0.55 / 0.80** (lower floor, looser merge) |
| Multi-person sustain | 3 ticks | **2 ticks** |
| no_face sustain | 5 ticks | 5 ticks |
| Devices (`laptop/tv/monitor`) | ≥1 @0.50 (own screen invisible ⇒ any = extra) | ≥2 @0.50 (own PC expected) |
| Scan threat floors | person .65 · phone .55 · screens .60 (+2-frame persistence) | same |
| Frozen feed | — | framesDecoded stuck ≥ 4 ticks |

Full constants table lives in `lib/constants.ts` (single source of truth; header `APP_VERSION` bumps with every shipped change).

## 5. Frozen Room-Feed Detection (v3.5.31) — trust layer for all secondary evidence

`pc.getStats()` inbound-rtp video `framesDecoded` each tick → stuck ≥`ROOM_STALE_TICKS`(4) ⇒ `roomStale`: banner "room NOT monitored", event-log entry, and **all secondary-camera violation checks skipped** until frames advance (recovery banner on resume). Rationale: WebRTC often reports `connected` while a backgrounded phone delivers no frames — a frozen empty frame would otherwise farm false `no_face`.

## 6. Face Verification Workflow (setup gate) — *presence, not identity*

Gate (3 consecutive 1 Hz ticks, `FACE_STREAK_REQ`):
`primaryFaces === 1` (raw COCO @0.55) **AND** `secondaryFaces === 1` (`distinctPersonCount`, secondary thresholds).

- Pose sampling runs every 900 ms **regardless** of the face gate (v3.5.21) so facing-phone detection works exactly when the laptop loses the face.
- Pitch-baseline EMA (`0.8·old + 0.2·new`) calibrates whenever frontal ∧ |yaw|<0.12 — during face-check **and** exam (v3.5.28) so look-down deltas track real posture.
- Face lost ⇒ streaks + angle verdict reset (see STATE_MACHINE §4); during **exam** face loss never demotes state — Step 4 flags handle it.

**Explicit limitation (PROJECT_REVIEW F-1 / REQ-I1):** no embeddings, no biometric matching, no cross-camera identity comparison exist. UI "Identity confirmed" ≙ *presence + angle separation*.

## 7. Continuous Monitoring (exam, Step 4) — detector details

Per camera per tick (secondary skipped while `roomStale`):

- **no_face** — `personCount==0` **AND** no fresh face-api face on that camera (pose <2 s old; v3.5.33 backlight fix: silhouette kills COCO but face-api still lands) **AND** not (primary ∧ `facingPhone`); sustain 5 → flag.
- **multi_face** — `distinctPersonCount > 1`, per-camera floors/merges; sustain 3/2 → flag.
- **mobile_detected / laptop_detected** — per-frame (no sustain; accepted product decision), 10 s debounce only.
- **tab_switch** — window blur/visibilitychange (exam only), same debounce framework (`ef-tab_switch-primary` key).
- **Looking-away** (advisory, 2 s cadence own face-api pass @0.5):
  strongest breach of `|yaw|>0.25` (→L/R by sign) vs `pitch > base+0.10` (→DOWN) vs `pitch < base−0.13` (→UP); "Forward" = no breach.
  *Face-lost fallback* (v3.5.34): pose null but COCO sees a body ⇒ reuse **last known direction** (was hardcoded 'down' — the old "left/right never shows" bug). Suppressed while `facingPhone`. Sustain 2 → banner + `session:lookingAway` + advisory timeline snapshot. **Never counted.**
- **Facing-phone guidance (Step 3.5)** — phone frontal ∧ laptop not-frontal ∧ eyeRatio margin >0.05, sustained 900 ms ⇒ hint `facing_phone` (exam-only display), also feeds the no_face suppression above.

## 8. Angle validation & 360° scan

Deep-dives: [ANGLE_VALIDATION.md](ANGLE_VALIDATION.md) and [ROOM_SCAN.md](ROOM_SCAN.md).

## 9. Known accuracy ceilings (honest limits of current model choices)

1. `lite_mobilenet_v2` misses backlit silhouettes (mitigated by face-api fallback) and small/far phones; per-frame device flags inherit its false positives.
2. 68-landmark tiny head pose is noisy ⇒ looking-away is deliberately advisory-only; L/R/U/D fixes (v3.5.34) are logically verified but **pending real-device confirmation**.
3. Single-metric eyeRatio drives angle validation — see ANGLE_VALIDATION §6.
4. Upgrade path (host-app scope): quantized/larger detector, MediaPipe-class head pose, optical-flow for scan fusion (PROJECT_REVIEW §15 item 8).
