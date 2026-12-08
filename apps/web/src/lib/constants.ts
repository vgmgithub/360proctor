import { EXAM_FLAGS, EXAM_FLAG_TYPES, type ExamFlagType, type UnpairReason } from '@360/shared';

// ── Build/version marker ──────────────────────────────────────────────────────
// Shown in both PrimaryView and SecondaryView headers so you can visually
// confirm — without opening dev tools — that a deploy actually served the new
// bundle (PWAs are notorious for a stale cached build silently sticking
// around). Bump BOTH values on every change that ships; this is the single
// source of truth other code should not duplicate.
export const APP_VERSION   = 'v3.5.50';
export const APP_BUILD_TAG = 'low-light-alert'; // short slug for the latest change, for a quick "is this the one?" check

export const SERVER_URL = import.meta.env.VITE_SERVER_URL ?? (import.meta.env.DEV ? window.location.origin : 'http://localhost:4000');
export const API_BASE   = (import.meta.env.VITE_API_BASE as string) || `${SERVER_URL}/api`;

export const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun3.l.google.com:19302' },
    { urls: 'stun:stun4.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
  iceCandidatePoolSize: 10,
};

export const UNPAIR_REASONS: { value: UnpairReason; label: string }[] = [
  { value: 'network_drop',  label: 'Network drop' },
  { value: 'battery',       label: 'Battery died' },
  { value: 'phone_restart', label: 'Phone restarted' },
  { value: 'camera_issue',  label: 'Camera issue' },
  { value: 'other',         label: 'Other' },
];

export const SCAN_DURATION          = 10;   // seconds for 360° room scan
export const SCAN_MOTION_THRESHOLD  = 0.30; // 30% of pixels must change (panning motion)
export const SCAN_FRAME_SAMPLE_MS   = 2000; // capture frame every 2 seconds for motion analysis
export const FACE_STREAK_REQ = 4;    // consecutive both-camera confirmations before ready (v3.5.45: 3→4 keeps ≈3 s at the 700 ms tick)

// ── iTest auto-proctoring profile (v3.5.45) ─────────────────────────────────
// Detection models, confidences and check timings for the PRIMARY (laptop)
// camera are taken from the iTest exam engine's auto-proctoring engine
// (saas/itest/frontend/public/proctor-engine/examproctor.js, `T` object), so
// both products judge the laptop webcam the same way. Flag types and their
// termination limits are NOT changed here (they live in packages/shared/flags.json).
// The SECONDARY (phone) camera keeps its own tuned values below (`*_SEC`),
// re-expressed in ticks so their wall-clock timing is unchanged.
export const DETECT_TICK_MS            = 700;   // iTest OBJ_LOOP_MS — COCO-SSD people/phone/device tick (was 1000)
export const DETECT_FLAG_COOLDOWN_MS   = 30000; // iTest COOLDOWN_MS — min gap before re-counting a still-active flag (was 10 s)
export const ITEST_PERSON_SCORE        = 0.55;  // iTest PERSON_SCORE — person presence AND person count
export const ITEST_PHONE_SCORE         = 0.35;  // iTest PHONE_SCORE
export const ITEST_DEVICE_SCORE        = 0.35;  // iTest DEVICE_SCORE (laptop/tv/monitor)
export const MOBILE_SUSTAIN_TICKS      = 2;     // iTest SUSTAIN.mobileDetect (≈1.4 s)
export const DEVICE_SUSTAIN_TICKS      = 3;     // iTest SUSTAIN.extraDevice  (≈2.1 s)
// Looking-away (head pose, primary only) — iTest faceApiLoop + poseLoop
export const LA_GAZE_LOOP_MS           = 1500;  // iTest GAZE_LOOP_MS — face-api head-pose sample cadence
export const LA_DETECT_SCORE           = 0.5;   // iTest DETECT_SCORE — TinyFaceDetector scoreThreshold
export const LA_INPUT_SIZE             = 224;   // iTest TinyFaceDetectorOptions inputSize (face loop)
export const LA_YAW_DELTA              = 0.20;  // iTest FACE_YAW_DELTA   — |yaw − baseline| → left/right
export const LA_LEAN_YAW               = 0.06;  // yaw drift that sets the fallback direction (below the alarm delta)
export const LA_LEAN_FRESH_MS          = 6000;  // how long that remembered drift stays valid
export const LA_PITCH_DELTA            = 0.12;  // iTest FACE_PITCH_DELTA — |pitch − baseline| → up/down
export const LA_CALIB_MS               = 3000;  // iTest CALIB_MS — neutral collection before any verdict
export const LA_CALIB_MIN_SAMPLES      = 3;     // iTest: calibrates once ≥3 samples in CALIB_MS
export const LA_BASE_WINDOW_MS         = 45000; // iTest HEAD_BASE_WINDOW_MS — rolling-median baseline window
export const LA_BASE_MIN_SAMPLES       = 4;     // iTest: baseline updates once ≥4 samples in the window
export const LA_SUSTAIN                = 3;     // iTest SUSTAIN.lookingAway (≈4.5 s at 1.5 s)
export const LA_CLEAR                  = 2;     // iTest CLEAR — consecutive clear reads to drop it
// MoveNet SinglePose Lightning head-turn corroboration (iTest poseLoop)
export const POSE_LOOP_MS              = 1100;  // iTest POSE_LOOP_MS
export const POSE_FRESH_MS             = 1600;  // iTest POSE_FRESH_MS — how long a head reading stays usable
export const POSE_KP_SCORE             = 0.3;   // iTest POSE_KP_SCORE — min keypoint confidence
export const HEAD_FWD_RATIO            = 0.25;  // iTest — |nose.x − eyeMidX| / eyeSpan below → facing screen
export const HEAD_AWAY_RATIO           = 0.33;  // iTest — above → head turned away (gap = dead-band)

// ── Scan threat-detection accuracy (v3.5.7) ──────────────────────────────────
// COCO-SSD lite_mobilenet_v2 emits low-confidence false positives, especially on
// screens/reflections — e.g. the candidate's own face displayed on the laptop
// screen (visible in the room camera) gets detected as a "person" at ~55-60%.
// Two guards cut these false alarms without swapping the model:
//   1. Per-class minimum confidence — well above the generic 0.35.
//   2. Multi-frame persistence — a class must be detected in ≥ SCAN_MIN_THREAT_FRAMES
//      separate frames across the 10s scan before it counts as a real threat. Genuine
//      objects stay in view as the camera pans; momentary misdetections appear once.
export const SCAN_THREAT_MIN_SCORE: Record<string, number> = {
  person:       0.65,
  'cell phone': 0.55,
  laptop:       0.60,
  tv:           0.60,
  monitor:      0.60,
};
export const SCAN_THREAT_DEFAULT_SCORE = 0.60;
export const SCAN_MIN_THREAT_FRAMES    = 2;  // must appear in ≥2 detection cycles to count
// During the 360° scan a dedicated loop samples the room camera much faster than
// the 1 Hz exam loop, so a screen that only sweeps past the lens for ~1 s still
// lands in several frames. Without this density a second laptop at a different
// position is easily missed (only 1-2 frames at 1 Hz). (v3.5.20)
export const SCAN_DETECT_INTERVAL_MS   = 300; // ~3.3 samples/s → ~33 across a 10 s scan
// ── Cross-frame screen counting by PAN HEADING (v3.5.23) ─────────────────────
// The old approach counted "windows" — contiguous runs of frames with a screen
// visible, closing a window after a fixed time gap. That mis-fired badly: a single
// laptop dwelled on (or whose detection merely flickered) for >1.5 s opened a 2nd
// window → "multiple laptops" on ONE laptop.
//
// Instead, the phone streams its pan heading (device orientation) and every screen
// sighting is tagged with the heading it was seen at. Sightings are then clustered
// by heading: a single screen — even dwelled on or flickering — stays at ~one
// heading → ONE cluster; two screens at different room positions sit ≥ a wall apart
// → TWO clusters. Position, not time, separates them, so dwelling never splits.
export const HEADING_CLUSTER_DEG       = 70; // headings ≤ this apart belong to the same screen (v3.5.27: widened from 30° to prevent splitting one screen across a pan; two screens on different walls are >70° apart)
export const HEADING_MIN_CLUSTER_HITS  = 3;  // a cluster needs ≥ this many sightings to count (v3.5.27: raised from 2 to prevent orientation fluctuation from splitting one screen into two short clusters)
// Lower bar used only to confirm the candidate is *present* on the primary camera
// during the scan. Deliberately lenient (vs. 0.65 for the multi-person threat) so a
// genuinely-seated candidate isn't falsely flagged "absent" on a few weak frames.
export const SCAN_PERSON_PRESENCE_SCORE = 0.45;

// ── Exam flag config — thresholds are configurable here ───────────────────────
// `threshold` here is the DEFAULT limit; the examiner can override it per session
// on the face-check page (persisted to localStorage as the next default).
export const FLAG_CONFIG = Object.fromEntries(
  EXAM_FLAGS.map(f => [f.type, { threshold: f.threshold, label: f.label, icon: f.icon }]),
) as Record<ExamFlagType, { threshold: number; label: string; icon: string }>;

// Candidate-facing alert text per violation, worded by which camera saw it. Shown
// the instant detection fires (not waiting for the server ACK), so a phone / extra
// person / empty room camera surfaces a clear on-screen instruction immediately.
export const FLAG_ALERT_MESSAGE: Partial<Record<ExamFlagType, (src: 'primary' | 'secondary') => string>> = {
  no_face:         (s) => s === 'secondary' ? '🚫 No person on the room camera' : '🚫 Your face is not visible — please look at the camera',
  multi_face:      (s) => s === 'secondary' ? '👥 More than one person in the room' : '👥 Multiple people detected — only you are allowed',
  mobile_detected: (s) => s === 'secondary' ? '📱 Phone detected in the room' : '📱 Phone detected — please look at the camera',
  laptop_detected: (s) => s === 'secondary' ? '💻 Extra screen/device in the room' : '💻 Extra device detected near you',
  tab_switch:      () => '🚫 Stay on the exam tab',
  looking_away:    () => '👀 Please face the screen',
};

// The flags the laptop raises itself (its limits are editable on the face-check
// page), in display order. Phone-only flags carry the phone's own limits.
export const FLAG_TYPES: ExamFlagType[] = EXAM_FLAGS
  .filter(f => (f.raisedBy as readonly string[]).includes('primary'))
  .map(f => f.type);
export const FLAG_THRESHOLDS_LS_KEY = 'ef-thresholds-v1';

// Debounce: same flag+source won't fire again within this window WHILE the
// condition is continuously present. The moment it clears for ≥ 2 consecutive
// ticks the debounce is deleted, so the NEXT occurrence is treated as a fresh
// violation — not suppressed by the previous event's 10-second window.
export const EXAM_FLAG_DEBOUNCE_MS    = 10_000;
export const FLAG_CLEAR_RESET_TICKS   = 2;  // consecutive "clear" frames before debounce resets

// ── Camera-angle separation check (v3.5.11, all tunable) ─────────────────────
// The two cameras must view the candidate from DIFFERENT angles — otherwise the
// phone is right next to / above the laptop and adds no coverage.
//
// We compare the apparent head-yaw in BOTH cameras at the same instant and take
// the difference. The yaw of a single camera only tells you where the candidate
// is *looking* relative to that camera (useless — they can look anywhere). But the
// DIFFERENCE |yaw_secondary − yaw_primary| cancels out where they're looking and
// equals the angular separation between the two cameras around the head:
//   • cameras co-located  → both see the same pose → diff ≈ 0  → SAME angle (warn)
//   • cameras well apart  → poses differ            → diff large → different (pass)
// A strong-profile secondary that face-api can't even land-mark, while COCO-SSD
// still sees a person there, is itself proof of a steep different angle → pass.
// v3.5.25 — the real angle metric. Yaw collapses to ≈0 on a profile, so the old
// |Δyaw| test read a frontal-laptop + profile-phone (the CORRECT setup) as the
// "same angle" and blocked Proceed almost always. eyeRatio (inter-eye span ÷ box
// width) does NOT collapse — it is large head-on and small in profile. Two cameras
// are at genuinely DIFFERENT angles when one sees the face frontal and the other
// sees a profile, i.e. their eyeRatios differ by more than this gap. Co-located
// cameras see the same pose → eyeRatios match → small gap → "same angle" (correct).
// Leniency note: a small gap means we err toward PASS (different), because the team's
// complaint was false BLOCKS, and a false pass on this advisory gate is low-cost.
export const ANGLE_EYERATIO_GAP       = 0.08; // min |eyeRatio_pri − eyeRatio_sec| to call it "different"
export const ANGLE_SAMPLE_WINDOW      = 5;    // rolling buffer of recent angle samples
export const ANGLE_MIN_SAMPLES        = 3;    // need this many before a verdict is trusted
export const ANGLE_CONFIRM_TIMEOUT_MS = 9000; // no verdict AT ALL by now (face-api can't landmark) → stop blocking
export const ANGLE_SAMPLE_INTERVAL_MS = 900;  // how often to take an angle sample
// A CONFIRMED "same angle" verdict blocks intentionally (the phone really is
// mis-placed) — but never forever. After this long continuously blocking during
// face-check, stop hard-blocking and let the candidate proceed as UNVERIFIED
// (examiner should eyeball the placement). Longer than the null timeout above:
// the candidate needs time to physically reposition before we give up. (v3.5.38)
export const ANGLE_SAME_TIMEOUT_MS = 25000;
// Mid-exam the angle verdict is frozen: eyeRatio tracks head turns, not phone
// placement, so normal head movement read as "angle changed". It is only
// re-measured for this long after the phone reports a physical move.
export const ANGLE_RECHECK_WINDOW_MS = 20000;
// Phone battery at or below this (and not charging) warns the candidate/examiner.
export const LOW_BATTERY_PCT = 20;

// ── Looking-away: left/right (yaw) + up/down (pitch) (v3.5.24, rebuilt v3.5.42) ──
// Yaw magnitude on the primary camera that triggers a left/right "looking away".
export const LOOKING_AWAY_YAW_THRESHOLD = 0.25;
// Pitch deviation from the candidate's CALIBRATED forward baseline that triggers
// an up/down "looking away". v3.5.42: pitch is now roll-corrected and normalized
// by the INTER-OCULAR span instead of the noisy face-box height (see
// readFacePose) — the units are ~3× the old boxH units, so both deltas were
// rescaled. The asymmetry also flipped to match the approved design: DOWN now
// needs MORE deviation than UP, because a mild down-glance (screen, keyboard)
// is normal seated posture — the old smaller down-delta was one reason nearly
// every movement classified as "Looking Down". TUNABLE — surfaced in the debug
// panel ("pitch" row) for device calibration.
export const LOOKING_AWAY_PITCH_DOWN_DELTA = 0.40; // pitch baseline + this → looking DOWN
export const LOOKING_AWAY_PITCH_UP_DELTA   = 0.30; // pitch baseline − this → looking UP
// v3.5.42: up/down verdicts REQUIRE a calibrated per-person baseline. This
// default is no longer used by the looking-away check (a hardcoded "typical"
// baseline was structurally wrong: a laptop webcam looks UP at the face, so
// real resting pitch sits far above any fixed guess — the main reason "down"
// fired at rest). Kept exported for the archived App.dark-backup.tsx only.
export const PITCH_BASELINE_DEFAULT        = 0.30;
// Number of consecutive MEDIAN-FILTERED gaze samples past threshold before the
// advisory fires (see LOOKING_AWAY_MEDIAN_WINDOW below).
export const LOOKING_AWAY_STREAK        = 2;
// v3.5.42 — filtering & decision layer (approved looking-away design):
export const LOOKING_AWAY_SAMPLE_MS     = 1000; // gaze inference cadence (was a hardcoded 2000 — halved so the median filter doesn't double latency)
export const LOOKING_AWAY_MEDIAN_WINDOW = 3;    // median-of-N spike filter on raw yaw/pitch — single-frame landmark glitches can no longer flip a verdict
export const LOOKING_AWAY_DOMINANCE     = 1.2;  // winning axis must beat the runner-up by this factor (normalized scores), else hold the prior verdict — stops diagonal flip-flop and biased-axis wins

// ── "Facing the phone" guidance for the secondary (v3.5.18 / v3.5.21) ────────
// Decided by comparing how frontal the face looks in EACH camera. The phone sits
// to one side, so when the candidate faces the laptop the phone sees a profile;
// when they turn to the phone the phone sees them frontally while the laptop now
// sees a profile (or loses the face entirely). "Facing the phone" = phone view
// clearly more frontal than the laptop's, sustained past FACING_PHONE_MS.
// Consecutive 1 Hz ticks with no face before 'face not visible' shows on both devices.
// Low light: mean camera brightness 0-255 (same limits as the phone app).
export const LOW_LIGHT_LUMA         = 55;
export const LOW_LIGHT_RECOVER_LUMA = 70;
export const LOW_LIGHT_SUSTAIN_MS   = 2000;
export const FACE_MISSING_TICKS   = 2;
export const FACING_PHONE_MS      = 900;  // must persist this long before nudging (≈2 pose ticks)
// Frontal-vs-profile discrimination from the eye-span ratio (see readFacePose).
// A face counts as "frontal" once its inter-eye span is at least this fraction of
// the face-box width; below it the head is turned far enough to be a profile. This
// REPLACES the old raw-yaw test, which collapsed to ≈0 on a profile and so could
// not tell a profile from a frontal face. TUNABLE — surfaced in the debug panel
// ("eyeR") so it can be set against real values.
export const FRONTAL_EYE_RATIO    = 0.20; // eye-span ÷ face-box width above which = frontal
export const FRONTAL_RATIO_MARGIN = 0.05; // phone eyeRatio must beat the laptop's by this much
// "Looking DIRECTLY at the phone" (v3.5.46) — stricter than merely "frontal":
// the phone must see the face square-on (wide eye span AND nose centred between
// the eyes). A partial turn toward the phone is NOT this — it is left to the
// normal looking-away check instead.
export const DIRECT_EYE_RATIO     = 0.24; // eye-span ÷ face-box width for a square-on face
export const DIRECT_MAX_YAW       = 0.20; // |nose offset along eye line ÷ eye span| for a square-on face
export const DIRECT_RATIO_MARGIN  = 0.06; // phone eyeRatio must beat the laptop's by this much
export const DIRECT_GAZE_MS       = 1500; // sustained this long before the warning

// ── Sustained-violation streaks (v3.5.25) ────────────────────────────────────
// The single biggest false-positive cause was a per-frame signal wired straight
// into the counter: one dropped WebRTC frame, or one COCO confidence dip below
// 0.55 while the person is plainly present, fired a violation. These streaks
// require a condition to hold for N consecutive 1 Hz ticks before it can count —
// a person clearly present never produces N misses in a row, so flicker is killed.
export const NO_FACE_SUSTAIN_TICKS    = 3; // PRIMARY — iTest SUSTAIN.noFace (≈2.1 s at 700 ms; was 5 × 1 s)
export const MULTI_FACE_SUSTAIN_TICKS = 2; // PRIMARY — iTest SUSTAIN.multiFace (≈1.4 s; was 3 × 1 s)
export const NO_FACE_SUSTAIN_TICKS_SEC = 7; // SECONDARY — unchanged ≈5 s, re-expressed for the 700 ms tick
// "Multiple people" counts DISTINCT person boxes. COCO often emits several
// overlapping/duplicate boxes for one body (raised arm, torso split, reflection),
// so we de-duplicate by overlap before counting and use the project's stricter
// person-confidence floor (0.65) rather than 0.55.
export const MULTI_FACE_MIN_SCORE     = 0.65; // person-confidence floor (PRIMARY/laptop — sharp local feed)
export const PERSON_MERGE_IOU         = 0.30; // boxes overlapping more than this = same person (PRIMARY)
export const PERSON_MERGE_CONTAIN     = 0.60; // a box this contained inside another = same person (PRIMARY)
// The room (secondary) camera analyses a compressed, adaptively-downscaled WebRTC
// copy of a WIDE shot, so a genuine 2nd person frequently scores well under 0.65 and
// can partly overlap the candidate. Use a lower floor and LOOSER merge there (higher
// thresholds merge FEWER boxes ⇒ two close people stay distinct). The 3-tick sustain
// (MULTI_FACE_SUSTAIN_TICKS) stays as the false-positive guard. (v3.5.28)
export const MULTI_FACE_MIN_SCORE_SEC = 0.45;          // lower floor — a 2nd person in the wide room shot is small/lossy
export const PERSON_MERGE_IOU_SEC     = 0.55;
export const PERSON_MERGE_CONTAIN_SEC = 0.80;
export const MULTI_FACE_SUSTAIN_TICKS_SEC = 3;         // room camera: unchanged ≈2 s (v3.5.45: 2 → 3 ticks for the 700 ms tick)

// ── Frozen room-feed detection (v3.5.31) ─────────────────────────────────────
// WebRTC can keep reporting "connected" while the phone's video is frozen (OS
// throttling, radio handover, app half-suspended). The AI would then keep
// analysing the same stale frame — a frozen empty frame even climbs no_face
// falsely. Detected by watching the inbound framesDecoded stat: if it stops
// advancing for this many consecutive 1 Hz ticks, the room feed is stale and
// secondary-camera violations are suppressed until frames flow again.
export const ROOM_STALE_TICKS = 6; // unchanged ≈4 s (v3.5.45: 4 → 6 ticks for the 700 ms tick)

// ── 360°-scan pan-rotation requirement (v3.5.31, fixed v3.5.40) ──────────────
// The motion check alone only proves pixels changed — waving the phone at the
// ceiling passes it. When orientation-sensor data is available, the phone must
// have COVERED at least this many degrees of unique heading for the scan to
// count as a real turn around the room. v3.5.40: coverage is now measured as
// the number of DISTINCT heading bins visited (bin size below) × bin size —
// the previous implementation accumulated Σ|Δheading|, which wiggling the
// phone ±20° (or plain sensor jitter) could inflate past 270° without ever
// turning around the room. Unique bins are immune to oscillation and noise.
// No sensor data (permission denied / unsupported) → falls back to the motion
// check alone (plus the primary-side scene-diversity check below).
export const SCAN_MIN_ROTATION_DEG = 270;
export const SCAN_HEADING_BIN_DEG  = 10; // coverage bin size (36 bins per full turn)

// ── Scan scene-diversity check (v3.5.40, primary-side) ──────────────────────
// Defends the case the IMU + motion gates cannot: rotating in place with the
// camera at the ceiling/floor, or panning a blank wall. Every fast-scan tick
// the primary reduces the room feed to a tiny grayscale signature; a frame
// whose signature differs from EVERY kept keyframe by more than the distance
// threshold becomes a new keyframe. A genuine room pan passes many distinct
// scenes (furniture, walls, windows); a ceiling sweep or in-place spin at one
// wall yields very few. Deliberately forgiving thresholds — false-failing a
// legitimate scan in a sparse room is worse than missing a lazy one (retry
// flow exists either way).
export const SCAN_SCENE_GRID_W        = 16;   // signature grid width (cells)
export const SCAN_SCENE_GRID_H       = 12;   // signature grid height (cells)
export const SCAN_SCENE_KEYFRAME_DIST = 0.07; // mean |Δluminance| (0..1) to count as a new scene
export const SCAN_MIN_DISTINCT_SCENES = 5;    // fewer distinct keyframes than this → "room not shown"
export const SCAN_SCENE_MIN_SAMPLES   = 15;   // only judge diversity if the scan loop actually sampled this many ticks

// ── Scan laptop-visibility requirement (v3.5.40, REQ S-2) ────────────────────
// The room scan must show the candidate's own laptop/screen at least once —
// a pan that never shows the exam machine proves nothing about its
// surroundings. Lenient floor + small persistence so a real laptop passing
// through the frame isn't missed, while a single-frame fluke doesn't count.
export const SCAN_LAPTOP_SEEN_MIN_SCORE  = 0.5;
export const SCAN_LAPTOP_SEEN_MIN_FRAMES = 2;

// ── Scan screen object tracker (v3.5.40, Layer 3) ────────────────────────────
// Cross-frame identity for screens during the scan. The heading-cluster check
// (Layer 2) only works when the orientation sensor streams — before v3.5.40 a
// second laptop appearing LATER in a sensor-less scan was silently merged with
// the first (Layer 1 only catches simultaneous screens). The tracker follows
// each detected screen across ticks by bbox overlap (and heading proximity
// when available); a screen re-appearing after a real disappearance gap forms
// a NEW track. Sensor-less verdicts are reported as "review" issues (soft),
// because without headings a full-circle pan legitimately revisits the FIRST
// screen at the end — tracks born in the wrap-tail are treated as ambiguous.
export const SCREEN_TRACK_IOU             = 0.15; // bbox overlap → same screen across consecutive ticks
export const SCREEN_TRACK_IOU_MAX_GAP     = 2;    // bbox continuity only valid across ≤ this many ticks (stale boxes must not capture new screens)
export const SCREEN_TRACK_HEADING_DEG     = 30;   // heading proximity → same screen (sensor mode)
export const SCREEN_TRACK_NEW_HEADING_DEG = 45;   // heading separation required to open a new track (sensor mode)
export const SCREEN_TRACK_GAP_TICKS       = 5;    // sensor-less: no screen for ≥ this many ticks (~1.5 s) → later screen may be new
export const SCREEN_TRACK_MIN_HITS        = 3;    // a track needs ≥ this many sightings to count (mirrors HEADING_MIN_CLUSTER_HITS)
export const SCREEN_TRACK_WRAP_TAIL_TICKS = 5;    // sensor-less tracks born this close to scan end = ambiguous (360° wrap revisit)

// Consecutive fast-scan samples (~300 ms each) with no person on the PRIMARY
// camera before "candidate left the seat during the scan" is recorded (~3 s).
export const SCAN_ABSENT_STREAK_SAMPLES = 10;

// ── Advisory-event display config (v3.5.34) ──────────────────────────────────
// Label/icon for advisory-only timeline entries that AREN'T a real ExamFlagType
// (looking_away already is one — see FLAG_CONFIG above — these are the ones
// that aren't, so they can't go through that map).
export const ADVISORY_CONFIG: Record<'angle_warning' | 'phone_moved', { label: string; icon: string }> = {
  angle_warning: { label: 'Camera Angle Changed', icon: '📐' },
  phone_moved:   { label: 'Phone Moved',          icon: '📳' },
};

// ── Sensor-based phone-movement detection during the exam (v3.5.34) ─────────
// Complements the vision-based angle check: the phone's orientation sensor is
// instant and reliable at detecting "the phone was physically picked up/moved,"
// whereas the vision check needs a fresh face-api read on both cameras and can
// lag several seconds. When available (falls back to vision-only if the sensor
// permission was denied/unsupported), a heading deviation past this threshold
// from the established baseline triggers an immediate vision re-check instead
// of waiting for it to notice on its own.
export const PHONE_MOVED_THRESHOLD_DEG = 20;
export const PHONE_MOVED_DEBOUNCE_MS   = 8000;
