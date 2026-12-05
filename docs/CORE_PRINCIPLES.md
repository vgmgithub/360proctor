# Core Principle — Dual-Camera Detection Model

**Status:** Agreed design (2026-06-25). Some parts implemented, some pending — see [Implementation status](#implementation-status).
**Scope:** The two-device proctoring setup (PRIMARY = laptop webcam, SECONDARY = phone camera). This is the most important logic to get right in the 2nd-camera setup, because the two cameras are physically and functionally different and must **not** be treated the same.

---

## 1. The one principle: two cameras, two jobs

The single biggest mistake in the original code was treating both feeds identically (same COCO `person` check, same thresholds, same flags). They have different roles:

| | **PRIMARY (laptop)** | **SECONDARY (phone)** |
|---|---|---|
| **Role** | Watch the **face** | Watch the **presence / room** |
| **Detector to trust** | face-api **face** coordinates | COCO **person / body** |
| **"No face / absent" means** | Face not presented to the laptop (sustained) | **Entire person gone** from frame (sustained) |
| **Looking-away / pose** | ✅ measured here only | ❌ never (a side angle is *expected* to lose the face) |
| **Multi-person** | a 2nd face leaning in | a 2nd person in the room |

> **Why:** On a side/room camera, a turned head, a hand on the face, or holding the phone to the ear **will** lose face landmarks while the body is still clearly present. Treating "face landmarks missing" as "no face" on the secondary is the root of the biggest false-positive cluster. Face presence is a PRIMARY concern; body presence is a SECONDARY concern.

---

## 2. Three tiers on the PRIMARY face (the key shift)

Face-orientation problems must **not** be red violations. Only a truly absent candidate is a violation.

1. **Face frontal** → nothing.
2. **Face present but off** (looking down, hand on face, mild turn, brief loss) → **Posture / attention nudge.**
   - *Neutral / informational styling — NOT red, NOT amber, NEVER counts toward termination.*
   - Wording: gentle, e.g. "Sit upright and face the camera."
3. **Face truly absent**, sustained ~4–5 s, **AND** not facing the phone → **No-Face (red, counts).**

> Looking-down / hand-on-face / glancing = **posture nudge**, not a violation. Only *gone* = violation.

---

## 3. Detection rules (target design)

| Signal | Camera | Rule | Counts toward termination? |
|---|---|---|---|
| **No-Face** | Primary | face-api **face** absent, sustained ~4–5 s, **AND** not facing-phone | 🔴 Yes |
| **Person absent** | Secondary | COCO **body** count = 0, sustained ~4–5 s. **Never** face-based | 🔴 Yes |
| **Posture / Looking-away** | Primary only | pose off (left/right/up/down, look-down, brief face loss) while still present | 🟦 **Advisory only** — neutral, never terminates |
| **Multiple people** | Both | **de-duplicated** (NMS / overlap-merge) person count > 1, must persist 2–3 frames | 🔴 Yes |
| **Mobile / extra device** | Both | (existing COCO logic) | 🔴 Yes |
| **Camera angle "same angle"** | Both | advisory gate only (see §6) | ❌ No (gates "Proceed" only) |

**Cross-cutting rules:**
- **Temporal smoothing everywhere** — require **N consecutive frames** before *any* signal increments a counter. One bad WebRTC frame must never count.
- **Termination counter stays shared** primary+secondary per flag type (server keys on `sessionId + flagType`). The per-camera detection fixes above remove the false climbs, so the shared counter is acceptable.
- **Facing-phone suppression** applies on the PRIMARY (looking at the paired phone is legitimate, not a violation).

---

## 4. Scenario reality-check (what *should* happen)

| Candidate is… | Primary sees | Secondary sees | Correct behavior |
|---|---|---|---|
| Facing laptop, working | face ✓ | body ✓ | nothing |
| Glances at phone (in hand) | profile, face lost | body ✓, face turned | **nothing** — facing-phone suppresses primary; secondary body present |
| Hand on chin / rubbing face | face maybe lost briefly | body ✓ | posture nudge at most (not red) |
| Looks down at desk | face tilted/lost | body ✓ | **Posture / looking-away (down)** — *not* no-face |
| Turns head talking | face profile | body ✓ | Posture / looking-away (primary) only |
| **Leaves the seat** | no face **and** no body | body **gone** | ✅ **No-face / person-absent fires** (sustained) |
| Second person enters | 2nd face | 2nd body | ✅ Multiple people (after de-dup + persistence) |

---

## 5. Why the original logic was wrong (verified root causes)

Confirmed by reading `apps/web/src/App.tsx` + `server/src/sockets/index.ts` (adversarially verified):

- **No-Face** was gated on COCO **body** detection ≥ 0.55 on *both* cameras — not face. On a lossy WebRTC phone stream the body score dips under 0.55 for a tick → "no face" even with a face plainly visible (a green face-box showed while No-Face counted). Facing-phone suppression existed for primary only. The server merges both cameras into one counter, so both cameras' flicker climbs the same total.
- **Multiple People** counted COCO `person` boxes with **no de-duplication** (no NMS/IoU/overlap/area check — the count never even reads the bbox). A raised arm, torso-split, reflection, or background object → a 2nd "person" box on one person.
- **Looking-away** used a nose-offset yaw the code *itself labels "UNRELIABLE,"* threshold too tight, **no smoothing** (one raw frame), and an uncalibrated pitch baseline (hard-coded `0.30` fallback). It fired while frontal — and was wired to **terminate**.
- **Camera-angle** yaw **collapses to ~0 on a profile too**, so the separation metric can't tell a co-located pair from a well-separated one.

The unifying flaw: **per-frame detection at 1 Hz, no smoothing, no spatial de-dup, gated on the wrong/noisy signal — wired straight into a termination counter.** (This is also why "good wifi feels fine" — fewer dropped frames = fewer flickers.)

---

## 6. Decisions on record (2026-06-25)

- **Primary no-face:** sustained face-absence only; brief loss → posture nudge (soft, not a flag).
- **Looking-away:** **advisory only** for now — never terminates. May promote to counting later, only after robustness fixes are validated on real devices.
- **Counter model:** keep **shared** (primary+secondary per flag) — simpler; per-camera detection fixes remove the false climbs.
- **Camera-angle:** left as a **separate follow-up** — it does not terminate, it only gates the "Proceed" button. Likely fix later: compare the reliable `eyeRatio` instead of the collapsing yaw, and/or demote to pure advisory.

---

## 7. Implementation status

🔨 = to implement, ✅ = done, 💡 = future.

**Done in v3.5.25** (all client-side — `apps/web/src/App.tsx` + `styles.css`):

- ✅ Primary `no_face` → COCO person-absent **sustained `NO_FACE_SUSTAIN_TICKS` (5 ≈ 5 s)** + facing-phone suppression. *Implementation note:* the dominant root cause was a single-frame COCO confidence dip on a lossy stream, which the sustain streak fully removes; we kept COCO body as the signal rather than adding a second per-second face-api pass (cost). A truly absent candidate (body gone) still fires after the window.
- ✅ Secondary `no_face` → COCO person-absent only, **sustained** (same 5-tick streak); no face dependence.
- ✅ Looking-away → **advisory only**: `checkFlag('looking_away')` removed (cannot terminate), banner restyled neutral cyan, facing-phone suppression added. Banner + proctor signal still emit.
- ✅ Multi-face → `distinctPersonCount()` de-duplicates overlapping/contained COCO boxes (IoU + containment), counts at the stricter `0.65` floor, and requires **`MULTI_FACE_SUSTAIN_TICKS` (3) consecutive frames**.
- ✅ Temporal-smoothing → per-source streak counters (`noFaceStreakRef`, `multiFaceStreakRef`) gate every counting decision; one bad frame can never increment.
- ✅ Camera-angle → switched from the collapsing `|Δyaw|` to **`|Δ eyeRatio| > ANGLE_EYERATIO_GAP` (0.08)**. A frontal-laptop + profile-phone now reads as "different" (pass); co-located cameras read "same" (warn). Still advisory (gates "Proceed" only).

**Still future (💡):**

- 💡 Promote looking-away to counting later, only after the head-pose estimate is validated as robust on real devices.
- 💡 Source-aware server counter (only if the shared counter proves insufficient after the above).
- 💡 Recordings retention/cleanup (server-side) so disk doesn't fill again.

These were **client-side only** (`apps/web/src/App.tsx` + `styles.css`). **No server/DB changes** were required.

---

## 8. Tunable thresholds (reference)

Defined in `apps/web/src/App.tsx`. When tuning, use the in-app **debug panel** (shows live yaw / pitch / eyeRatio / pitch-baseline).

| Constant | Meaning | Notes |
|---|---|---|
| person score `0.55` | COCO person **presence** floor (no_face) | a present person clears it easily; the sustain streak absorbs dips |
| `MULTI_FACE_MIN_SCORE` `0.65` | person floor for **multi-person** counting | stricter than presence — fewer spurious 2nd boxes |
| `NO_FACE_SUSTAIN_TICKS` `5` | consecutive absent ticks before no_face counts | ≈5 s at 1 Hz |
| `MULTI_FACE_SUSTAIN_TICKS` `3` | consecutive 2-person ticks before multi_face counts | ≈3 s at 1 Hz |
| `PERSON_MERGE_IOU` / `PERSON_MERGE_CONTAIN` `0.30` / `0.60` | overlap thresholds to merge duplicate person boxes | de-dup for multi-person |
| `ANGLE_EYERATIO_GAP` `0.08` | min \|Δ eyeRatio\| between cameras = "different angle" | low = err toward PASS (false blocks were the complaint) |
| `FRONTAL_EYE_RATIO` `0.20` | eye-span ÷ box-width above which a face is "frontal" | reliable signal (unlike yaw) |
| `LOOKING_AWAY_YAW_THRESHOLD` `0.25` | yaw magnitude = looking left/right | noisy; smoothing recommended |
| `LOOKING_AWAY_PITCH_DOWN_DELTA` / `UP_DELTA` `0.10` / `0.13` | pitch deviation from baseline = down / up | needs calibrated baseline |
| `PITCH_BASELINE_DEFAULT` `0.30` | fallback when uncalibrated | wrong per person/camera — skip up/down test if uncalibrated |
| `EXAM_FLAG_DEBOUNCE_MS` `10000` | min gap between same-flag counts | |
| flag thresholds | per-flag termination limits | examiner-overridable, persisted to localStorage |

---

*This document is the reference for the dual-camera detection model. Update it when the rules change.*
