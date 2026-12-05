# LOOKING_AWAY.md — Head-Pose / Looking-Away Detection

> Written at **v3.5.42** (`looking-away-pitch-fix`), when the module was rebuilt per the approved looking-away design. Signal: `apps/web/src/lib/detection.ts` (`readFacePose`). Decision layer: `apps/web/src/hooks/useDetectionLoop.ts` (gaze block in Step 4 + pitch-baseline calibration in Step 3). Tunables: `lib/constants.ts` (`LOOKING_AWAY_*`). Companions: [AI_PIPELINE.md](AI_PIPELINE.md), [VIOLATION_FRAMEWORK.md](VIOLATION_FRAMEWORK.md).
> **Advisory-only by policy (v3.5.25):** banner + timeline evidence, never a counted violation — the tiny landmark model is not accurate enough to end an exam on.

---

## 1. Purpose & States

Classify the candidate's head direction on the primary (laptop) camera into: **Forward · Left · Right · Up · Down**, while ignoring **minor natural movement** and flagging only **real, sustained distraction**. Suppressed while legitimately facing the paired phone.

## 2. Review Findings (v3.5.42) — why "Looking Down" dominated

The review covered pitch, yaw, roll, normalization, camera calibration, landmark extraction, filtering, and timers. Four compounding root causes, in order of impact:

| # | Cause | Mechanism |
|---|---|---|
| 1 | **Baseline chronically too low** | Down fired when `pitch > base + 0.10` with `base` defaulting to a hardcoded 0.30. A laptop webcam sits **below** the face looking **up**, so real resting pitch was far higher — `downMag` was ≥0 *at rest*, before any movement. The runtime calibration that should have fixed it was gated too tightly (frontal + \|yaw\|<0.12) and often never fired. |
| 2 | **Pitch normalized by `boxH`** | The TinyFaceDetector box height is noisy and shrinks under any yaw turn → pitch **inflated** on sideways movement → left/right turns leaked into the down axis. |
| 3 | **Raw `max()` of mixed-unit magnitudes** | With down biased positive (cause 1), it won the argmax on most frames regardless of the real motion. |
| 4 | **Face-loss defaulted to `'down'`** | When landmarks dropped (exactly what big turns cause) with a body present, the fallback direction was `?? 'down'`. |

Plus two structural weaknesses: **no roll correction** (head tilt bled into both axes via raw image coordinates) and **no smoothing of raw angles** (only a 2-sample streak on the *decision* — a single glitched landmark frame flipped the verdict).

**Camera calibration:** none is used or needed at this heuristic level — the v3.5.42 normalization (inter-ocular units) is intrinsics-free by construction. True camera intrinsics only become relevant for the future 3D solvePnP/MediaPipe upgrade (see §6).

**Landmark extraction:** face-api 68-point tiny model, `detectSingleFace` at scoreThreshold 0.5 on the primary. Eye centers = mean of each 6-point eye ring (stable); nose tip = `getNose()[3]` (landmark 30) for pitch, last nose point for yaw (kept unchanged — its constant lateral bias is absorbed by the |yaw| threshold and is device-verified). Landmark jitter is the dominant noise source → handled by the median filter, not by trusting single frames.

## 3. The Signal (v3.5.42 `readFacePose`)

Roll-corrected face frame: **û** = unit vector along the eye line, **v̂** = perpendicular (chin-ward). `span` = inter-ocular distance (`hypot`, roll-immune).

- **yaw** = (nose − eye-mid) · û ÷ span — offset *along* the eye line.
- **pitch** = (noseTip − eye-mid) · v̂ ÷ span — offset *perpendicular* to the eye line, in **inter-ocular units** (≈3× the old boxH units). Grows looking down, shrinks looking up (v3.5.34 device-verified orientation preserved).
- **eyeRatio / frontal** — unchanged semantics (span ÷ boxW ≥ 0.20), now roll-immune too.
- Eyes collapsed to <5 px → **null** (pose unmeasurable) instead of fake zeros.

Properties proven by the regression suite: 20° roll changes neither axis (<0.01); a yaw turn leaves pitch untouched; the old formula on the same synthetic rigs shifted pitch >5% under roll and inflated it ~18% under yaw (the fake-"down" reproductions).

## 4. Decision Layer

1. **Median-of-3 spike filter** (`LOOKING_AWAY_MEDIAN_WINDOW`) on raw yaw & pitch — single-frame glitches discarded before thresholding. Window flushed on face loss (no mixing across gaps).
2. **Mandatory per-person baseline** — up/down verdicts are **disabled** until the Step-3 calibration has captured a resting pitch (EMA 0.8/0.2, gate widened to frontal + \|yaw\|<0.15; runs from face-check onward, so it exists within seconds). No hardcoded default is ever judged against (`PITCH_BASELINE_DEFAULT` is retired from verdicts).
3. **Normalized axis scores** — `score = deviation ÷ own threshold`; breach ⇔ score > 1. Comparable across axes, unlike the old mixed-unit max.
4. **Axis dominance** (`LOOKING_AWAY_DOMINANCE` 1.2) — the winner must beat the runner-up by 1.2× (or be the only breach), else the **prior** verdict is held. Kills diagonal flip-flop.
5. **Face-loss trajectory** — body present but no landmarks ⇒ hold the last known direction; if none, **stay silent**. Never a fabricated 'down'.
6. **Streak / timers** — verdict must persist `LOOKING_AWAY_STREAK` (2) consecutive samples at `LOOKING_AWAY_SAMPLE_MS` (1000 ms, was a hardcoded 2000) ⇒ fires ≈3 s after a movement starts (median crossover + streak); clears ≈1–2 s after return. The cadence was halved so the median filter doesn't double latency. `facingPhone` suppression and the advisory-only emit/clear logic are unchanged.

**State differentiation:** *Forward* = scores ≤1 · *minor natural movement* = sub-threshold or non-sustained (median+streak absorb it) · *real distraction* = sustained dominant breach · *Left/Right* = yaw sign · *Up/Down* = calibrated pitch deviation, asymmetric.

## 5. Tunables (v3.5.42 values — device pilot expected)

`LOOKING_AWAY_YAW_THRESHOLD 0.25` (unchanged) · `LOOKING_AWAY_PITCH_DOWN_DELTA 0.40` · `LOOKING_AWAY_PITCH_UP_DELTA 0.30` — rescaled to inter-ocular units **and asymmetry flipped**: down now needs *more* deviation than up (a mild down-glance at screen/keyboard is normal posture; the old smaller down-delta was part of cause 1) · `LOOKING_AWAY_STREAK 2` · `LOOKING_AWAY_SAMPLE_MS 1000` · `LOOKING_AWAY_MEDIAN_WINDOW 3` · `LOOKING_AWAY_DOMINANCE 1.2`. Live pitch + baseline are in the debug panel for on-device tuning of the two deltas.

## 6. Regression & Limits

- **Regression (v3.5.42):** web type-check + build clean; 21-assertion logic suite passed (geometry decoupling, old-bug reproductions, classifier verdicts incl. no-baseline and diagonal-hold, median behavior). Angle-check and facing-phone consumers of `readFacePose` are unaffected (eyeRatio/frontal semantics preserved; `span<5 → null` maps to the same downstream outcomes the near-zero eyeRatio did).
- **Pending device verification:** the two pitch deltas in the new units, and baseline capture speed on real seating postures.
- **Known ceiling:** this remains a 2D landmark heuristic. Eyes-only glances (head still) are invisible; extreme profiles lose landmarks (handled by trajectory-hold, not measurement). The durable fix is the approved 3D design — MediaPipe facial transformation matrix + torso-relative angles + per-session neutral calibration — shared with the camera-angle module's planned host-app upgrade.
