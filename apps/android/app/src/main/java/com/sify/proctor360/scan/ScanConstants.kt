package com.sify.proctor360.scan

/**
 * Detection constants for the 360° room scan.
 * Values mirror ANDROID_DETECTION_SPEC.md §5 (baseline v3.5.42).
 * When constants.ts changes, update ANDROID_DETECTION_SPEC.md and this file in the same commit.
 */
object ScanConstants {
    const val SCAN_DURATION_MS = 10_000L
    const val DETECT_INTERVAL_MS = 300L         // ≈33 analysis cycles over 10 s
    const val HEADING_EMIT_INTERVAL_MS = 125L   // ≈8 Hz to primary

    // Rotation coverage — IMU heading bins
    const val HEADING_BIN_DEG = 10.0            // bin granularity
    const val MIN_ROTATION_DEG = 270.0          // must visit this many distinct degrees of bins

    // Motion fallback (pixel diff) — used only when no rotation sensor
    const val MOTION_THRESHOLD = 0.30f          // 30% pixel change
    const val MOTION_FRAME_SAMPLE_MS = 2_000L

    // Threat confidence floors (retune on full-resolution native frames in Phase 6)
    const val SCORE_PERSON = 0.65f
    const val SCORE_CELL_PHONE = 0.55f
    const val SCORE_SCREEN = 0.60f              // laptop / tv / monitor
    const val SCORE_LAPTOP_LENIENT = 0.50f      // laptop-must-be-seen check

    // Threat persistence — a threat must appear in ≥ this many 300 ms cycles
    const val MIN_THREAT_CYCLES = 2

    // Multiple-laptop threshold: flag when ≥2 laptops appear simultaneously
    const val MULTI_LAPTOP_MIN_FRAMES = 2  // must appear together in ≥2 cycles to flag

    // Scene diversity (16×12 grayscale signature)
    const val SCENE_GRID_W = 16
    const val SCENE_GRID_H = 12
    const val SCENE_KEYFRAME_DIST = 0.07f       // mean |Δluma| threshold for a new scene
    const val SCENE_MIN_DISTINCT = 5            // need ≥5 distinct scenes
    const val SCENE_MIN_SAMPLES = 15            // only judge if we got ≥15 detection ticks

    // Screen object tracker (sensor-less second-screen detection)
    const val TRACK_IOU_THRESHOLD = 0.15f
    const val TRACK_IOU_MAX_GAP_TICKS = 2       // recency gate: only associate within 2 ticks
    const val TRACK_HEADING_SAME_DEG = 30.0     // same track if heading within 30°
    const val TRACK_HEADING_NEW_DEG = 45.0      // new track if heading ≥45° from all tracks
    const val TRACK_GAP_TICKS = 5              // disappearance gap = new track (sensor-less)
    const val TRACK_MIN_HITS = 3               // solid track needs ≥3 detections
    const val TRACK_WRAP_TAIL_TICKS = 5        // ignore new tracks in the last ~1.5 s

    // Screen cluster (Layer 2, sensor mode)
    const val HEADING_CLUSTER_DEG = 70.0
    const val HEADING_MIN_CLUSTER_HITS = 3

    // Candidate presence (primary side — mirrored for reference; not checked on Android)
    const val SCAN_PERSON_PRESENCE_SCORE = 0.45f
    const val SCAN_ABSENT_STREAK_SAMPLES = 10

    // COCO label strings returned by ML Kit object detection
    // ML Kit's default COCO labels use these exact strings:
    val LABEL_PERSON = setOf("person")
    val LABEL_PHONE = setOf("cell phone")
    val LABEL_SCREEN = setOf("laptop", "tv", "monitor", "screen", "computer", "notebook")
    // ML Kit may return any of these for a laptop depending on model version
    val LABEL_LAPTOP = setOf("laptop", "computer", "notebook", "personal computer")

    // ── Low light ────────────────────────────────────────────────────────────
    /** Mean frame brightness (0-255) below which the room is too dark to scan */
    const val LOW_LIGHT_LUMA = 55
    /** Brightness needed to clear the warning again (hysteresis) */
    const val LOW_LIGHT_RECOVER_LUMA = 70
    /** Must stay dark (or bright again) this long before the verdict changes */
    const val LOW_LIGHT_SUSTAIN_MS = 2_000L
}
