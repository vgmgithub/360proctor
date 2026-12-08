package com.sify.proctor360.monitor

/**
 * Detection constants for face check and exam monitoring.
 * Values mirror ANDROID_DETECTION_SPEC.md §2–§4 (baseline v3.5.42).
 */
object MonitorConstants {

    // ── Angle check (face check phase) ──────────────────────────────────────
    /** min |eyeRatio_primary − eyeRatio_secondary| = "different angle" (pass) */
    const val ANGLE_EYERATIO_GAP = 0.08f
    /** Eye span ÷ face-box width above which a face is considered frontal */
    const val FRONTAL_EYE_RATIO = 0.20f
    /** Rolling window for angle samples */
    const val ANGLE_SAMPLE_WINDOW = 5
    /** Min samples before a verdict is issued */
    const val ANGLE_MIN_SAMPLES = 3
    /** Cadence between pose samples (ms) */
    const val ANGLE_SAMPLE_INTERVAL_MS = 900L
    /** Stop blocking if no verdict within this window (ms) */
    const val ANGLE_CONFIRM_TIMEOUT_MS = 9_000L
    /** Give-up after confirmed "same angle" for this long (ms) */
    const val ANGLE_SAME_TIMEOUT_MS = 25_000L

    // ── Face check pass gate ─────────────────────────────────────────────────
    /** Person presence confidence floor (COCO body, secondary camera) */
    const val PERSON_PRESENCE_SCORE = 0.55f
    /** Consecutive ticks of one person seen before proceeding */
    const val FACE_STREAK_REQ = 3

    // ── Exam monitoring — violation streaks ──────────────────────────────────
    /** Person absent tick rate = 1 Hz; must be absent this many consecutive ticks */
    const val NO_FACE_SUSTAIN_TICKS = 5
    /** Multi-person: de-duped count ≥ 2 for this many consecutive ticks */
    const val MULTI_FACE_SUSTAIN_TICKS_SEC = 2
    /** Body presence minimum score (secondary) */
    const val BODY_PRESENCE_SCORE = 0.55f
    /** Multi-person minimum score (stricter) */
    const val MULTI_PERSON_SCORE = 0.45f    // retune on native frames
    /** IoU threshold for merging duplicate person boxes */
    const val PERSON_MERGE_IOU = 0.55f
    /** Containment threshold for merging duplicate person boxes */
    const val PERSON_MERGE_CONTAIN = 0.80f

    // ── Exam monitoring — debounce ───────────────────────────────────────────
    /** Same flag + source cannot fire again within this window (ms) */
    const val EXAM_FLAG_DEBOUNCE_MS = 10_000L
    /** Consecutive clear ticks before the debounce resets */
    const val FLAG_CLEAR_RESET_TICKS = 2

    // ── Phone moved (IMU) ────────────────────────────────────────────────────
    const val PHONE_MOVED_THRESHOLD_DEG = 20.0
    const val PHONE_MOVED_DEBOUNCE_MS = 8_000L
    /** Linear acceleration (m/s², gravity removed) above which the phone counts as picked up/shaken */
    const val PHONE_SHAKE_ACCEL_MS2 = 4.0f
    /** Wait after exam start / a detected move before (re)capturing the resting baseline */
    const val PHONE_MOVED_SETTLE_MS = 3_000L
    const val PHONE_MOVED_BANNER_MS = 6_000L

    // ── Frozen feed ──────────────────────────────────────────────────────────
    /** Suppress secondary violations after this many ticks with no new frame */
    const val ROOM_STALE_TICKS = 4

    // ── Default termination thresholds (server-enforced, examiner-overridable) ──
    const val THRESHOLD_NO_FACE = 5
    const val THRESHOLD_MULTI_FACE = 5
    const val THRESHOLD_MOBILE = 5
    const val THRESHOLD_LAPTOP = 5

    // ── Phase 4 — Lockdown thresholds ────────────────────────────────────────
    const val THRESHOLD_APP_BG     = 3
    const val THRESHOLD_PIN_EXIT   = 3
    const val THRESHOLD_CALL       = 2
    const val THRESHOLD_SCREEN_OFF = 3
}
