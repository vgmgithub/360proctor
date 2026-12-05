# ANGLE_VALIDATION.md — Camera Angle Validation Workflow

> Reviewed at **v3.5.39**; phone-move re-check **completed at v3.5.41** (`phone-move-recheck`). Core: `apps/web/src/hooks/useDetectionLoop.ts` (Step 3). Sensor trigger: `usePrimarySocket.ts` (`session:phoneMoved`) + `App.tsx` SecondaryView orientation effect. UI: `App.tsx` ready screen + countdown. Companions: [AI_PIPELINE.md](AI_PIPELINE.md), [STATE_MACHINE.md](STATE_MACHINE.md).
> **Classification: ⚠ Needs Improvement** — the review doc's **highest-priority** module. Core mechanism solid + an honesty layer; two clock issues + a single-metric ceiling remain (§6). The approved production-grade replacement (differential-azimuth, multi-cue MediaPipe design) is a host-app upgrade; v3.5.41 implements that design's **IMU-trigger semantics** ("physical move ⇒ void ALL prior trust ⇒ re-verify") within the current heuristic.

---

## 1. Goal

The two cameras must view the candidate from **genuinely different angles**. Reject a phone stuck beside the laptop (same viewpoint — adds no coverage); accept a real left/right side placement. Re-validate the instant the phone moves.

## 2. The Signal: eyeRatio gap

Per 900 ms pose sample, on **both** cameras, `readFacePose` yields `eyeRatio` (inter-eye span ÷ face-box width) — large head-on, small in profile, and crucially it does **not** collapse to ~0 on a profile the way raw yaw does. A sample is **"different angle" (pass)** when:

- `|eyeRatio_primary − eyeRatio_secondary| > ANGLE_EYERATIO_GAP` (0.08), **or**
- the laptop sees a face but the phone cannot land one while a person is present (steep profile ⇒ different by definition).

Two co-located cameras see the same pose ⇒ matching eyeRatios ⇒ small gap ⇒ "same angle" (block).

## 3. Voting & Verdict

- Rolling buffer `angleSamplesRef`, window `ANGLE_SAMPLE_WINDOW` (5), min `ANGLE_MIN_SAMPLES` (3).
- Verdict = majority "different" (`trueCount*2 ≥ len`).
  - **true** → `angleOk=true`, `angleVerified=true`, clear give-up latch.
  - **false** → `angleOk=false`, `angleVerified=false` (unless already "gave up").
- **Fast recovery:** while blocked (`angleOk===false`), the moment a "different" sample arrives the buffer is cleared, `angleOk→null`, and the clock restarts — so a correct reposition clears the warning immediately instead of waiting out old "same" votes.

## 4. Fallbacks, Timeouts & the Honesty Layer

| Situation | Behavior | `angleVerified` |
|---|---|---|
| Real majority verdict | as §3 | mirrors verdict |
| face-api can't landmark (poseError, `angleOk` still null) | don't block → `angleOk=true` | **false** |
| null verdict persists `ANGLE_CONFIRM_TIMEOUT_MS` (9 s) during face-check | proceed unstuck → `angleOk=true` | **false** |
| **same-angle** block persists `ANGLE_SAME_TIMEOUT_MS` (25 s) during face-check | latch `angleGaveUp`, allow proceed → `angleOk=true` | **false** |

`angleVerified` (v3.5.36) is the integrity flag: the ready screen shows **"Camera angle verified — phone correctly positioned"** only when a real vote passed; the fallback paths show **"⚠ Checks passed (angle unverified) — please visually confirm 30–45° to the side."** No path hard-deadlocks the candidate.

## 5. Lifecycle Across the Exam

- **Face-check:** verdict gates `front_cam → ready`; degrade demotes `ready → front_cam`; timeouts above apply.
- **Exam:** the check keeps running. On a real change vs `lastAlertedAngleOkRef` it fires "📐 angle changed" (degrade, + advisory snapshot) or "✅ Camera angle OK" (recovery). Using a **dedicated** ref here is the v3.5.39 fix — `angleOkRef` gets nulled between verdicts (fast recovery / phone-moved), so comparing against it made the recovery alert never fire and the stale "changed" message stick.
- **Sensor complement (`session:phoneMoved`, v3.5.34/37, completed v3.5.41):** phone IMU deviation ≥`PHONE_MOVED_THRESHOLD_DEG` (20°), `PHONE_MOVED_DEBOUNCE_MS` (8 s), **gated to exam-only** on the phone (v3.5.37 — during face-check the candidate is *supposed* to be moving the phone; letting the sensor fire there reset the vision buffer and prevented the check from ever settling). On receipt the primary voids **all** trust in the old placement — buffer, verdict (`angleOk→null`), sample cadence, give-up latch, verified flag — then the loop re-validates from scratch (verdict in ~3 clean samples ≈ 3 s). Vision remains the source of truth; the sensor is just a fast trigger.
- **Countdown UI (v3.5.38):** while blocked in face-check, a live "continuing in Xs" reads the same clock as the give-up timeout.

### 5.1 The v3.5.41 root-cause fix — "phone move detected, but re-check never landed"

The v3.5.34 handler cleared the vote buffer and nulled the verdict, but its promised "immediate re-check" was **incomplete in three ways**:

1. **`lastAngleCheckRef` was not reset** — the pose sampler still waited out the remainder of its 900 ms cadence before the first fresh sample (up to +1 s of dead time on a trigger whose whole point is immediacy).
2. **`angleGaveUpRef` was not cleared — the silent-failure path.** A candidate who entered the exam via the 25 s same-angle give-up (unverified placement, exactly the placement most worth re-checking) still had the latch set. The verdict applier skips **false** verdicts while latched, and mid-exam nothing can clear the latch except a *true* verdict (the face-loss reset is gated to non-exam). Net effect after a bad mid-exam reposition: fresh verdicts computed but never **applied** — `angleOk` stayed `null` for the rest of the exam, so no persistent off-angle warning, no phone-side `angleWarn`, and (since the exam-time null has deliberately no timeout) no deadline that would ever resolve it. Movement was *detected*; validation was never *re-triggered* in any consequential sense.
3. **`angleVerified` was not invalidated** — the UI kept claiming the old placement's "verified" status while the new placement was unjudged.

**Fix (v3.5.41, smallest possible):** three lines added to the `SESSION_PHONE_MOVED` handler — reset `lastAngleCheckRef` (sample next tick), clear `angleGaveUpRef` (a physical move voids a give-up that was about a placement that no longer exists; fresh verdicts must count), `setAngleVerified(false)` (mirror of the loop's own fast-recovery reset). Safe by construction: the event only fires mid-exam (v3.5.37 gate), the latch cannot re-set during the exam, and an exam-time `angleOk=false` is advisory-only (banner + off-angle indicators — no blocking, no counting, no state demotion). Face-check behavior is untouched. This is the approved differential-azimuth design's trigger rule — *IMU trigger ⇒ drop to re-verifying with no residual trust* — applied to the existing implementation.

## 6. Open Issues (PROJECT_REVIEW §12.2)

- **A-1 (MEDIUM):** `angleConfirmStartRef` is overloaded ("sampling started / last fast-recovery") but the 25 s give-up treats it as "blocking started" and is **not reset on a true→false transition**. A candidate fine for >25 s who *then* mis-places the phone can be un-blocked on the next tick — the warning flashes and expires instantly. Face-check-only (exam unaffected).
- **A-2 (MEDIUM):** the countdown inherits A-1's clock, so it can show wrong/instantly-zero seconds in that late-degrade case. Fix falls out of A-1.
- **Ceiling:** a single heuristic (eyeRatio gap) decides the review's highest-priority gate. Robustness (multi-cue: yaw sign agreement, landmark geometry, temporal stability) is the recommended hardening; device-level accuracy is unverified in this review.

## 7. State/Ref Cheat-Sheet

`angleOk` (state, renders) · `angleOkRef` (loop live read, nulled between verdicts) · `angleVerified` (real-vote vs fallback; voided on phone-move, v3.5.41) · `angleGaveUpRef` (25 s latch; cleared by true verdict, face-loss outside exam, or phone-move, v3.5.41) · `lastAlertedAngleOkRef` (mid-exam alert edge-detect, v3.5.39) · `angleConfirmStartRef` (clock; reset at fast-recovery/face-loss/scan-pass/resetToIdle/phone-move — **A-1: also needs true→false**) · `lastAngleCheckRef` (pose-sample cadence; zeroed on phone-move so the next tick samples, v3.5.41) · `angleWarnLeft` (countdown seconds) · `angleConfirmed` (examiner clicked Proceed).

## 8. Key Constants

`ANGLE_EYERATIO_GAP 0.08` · `ANGLE_SAMPLE_WINDOW 5` · `ANGLE_MIN_SAMPLES 3` · `ANGLE_SAMPLE_INTERVAL_MS 900` · `ANGLE_CONFIRM_TIMEOUT_MS 9000` · `ANGLE_SAME_TIMEOUT_MS 25000` · `FRONTAL_EYE_RATIO 0.20` · `FRONTAL_RATIO_MARGIN 0.05` · `PHONE_MOVED_THRESHOLD_DEG 20` · `PHONE_MOVED_DEBOUNCE_MS 8000`.
