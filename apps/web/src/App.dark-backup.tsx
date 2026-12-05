import { useEffect, useRef, useState, useCallback } from 'react';
import { type Socket } from 'socket.io-client';
import jsQR from 'jsqr';
import { createSocket } from './socket.js';
import {
  SocketEvents,
  type SessionJoinPayload,
  type SessionPairedPayload,
  type SessionUnpairedPayload,
  type RepairPayload,
  type UnpairReason,
  type DeviceRole,
  type RtcOfferPayload,
  type RtcAnswerPayload,
  type RtcIcePayload,
  type AiFlagPayload,
  type RecordingChunkPayload,
  type ScanRequestPayload,
  type ScanOkPayload,
  type ScanIssuesPayload,
  type FaceAlertPayload,
  type ExamFlagPayload,
  type ExamFlagAckPayload,
  type SessionClosedPayload,
  type ExamFlagType,
  type LookingAwayPayload,
  type ScanHeadingPayload,
  type LookAwayDirection,
} from '@360/shared';

const SERVER_URL = import.meta.env.VITE_SERVER_URL ?? 'http://localhost:4000';
const API_BASE   = (import.meta.env.VITE_API_BASE as string) || `${SERVER_URL}/api`;

const RTC_CONFIG: RTCConfiguration = {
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

const UNPAIR_REASONS: { value: UnpairReason; label: string }[] = [
  { value: 'network_drop',  label: 'Network drop' },
  { value: 'battery',       label: 'Battery died' },
  { value: 'phone_restart', label: 'Phone restarted' },
  { value: 'camera_issue',  label: 'Camera issue' },
  { value: 'other',         label: 'Other' },
];

const SCAN_DURATION          = 10;   // seconds for 360° room scan
const SCAN_MOTION_THRESHOLD  = 0.30; // 30% of pixels must change (panning motion)
const SCAN_FRAME_SAMPLE_MS   = 2000; // capture frame every 2 seconds for motion analysis
const FACE_STREAK_REQ = 3;    // consecutive both-camera confirmations before ready

// ── Scan threat-detection accuracy (v3.5.7) ──────────────────────────────────
// COCO-SSD lite_mobilenet_v2 emits low-confidence false positives, especially on
// screens/reflections — e.g. the candidate's own face displayed on the laptop
// screen (visible in the room camera) gets detected as a "person" at ~55-60%.
// Two guards cut these false alarms without swapping the model:
//   1. Per-class minimum confidence — well above the generic 0.35.
//   2. Multi-frame persistence — a class must be detected in ≥ SCAN_MIN_THREAT_FRAMES
//      separate frames across the 10s scan before it counts as a real threat. Genuine
//      objects stay in view as the camera pans; momentary misdetections appear once.
const SCAN_THREAT_MIN_SCORE: Record<string, number> = {
  person:       0.65,
  'cell phone': 0.55,
  laptop:       0.60,
  tv:           0.60,
  monitor:      0.60,
};
const SCAN_THREAT_DEFAULT_SCORE = 0.60;
const SCAN_MIN_THREAT_FRAMES    = 2;  // must appear in ≥2 detection cycles to count
// During the 360° scan a dedicated loop samples the room camera much faster than
// the 1 Hz exam loop, so a screen that only sweeps past the lens for ~1 s still
// lands in several frames. Without this density a second laptop at a different
// position is easily missed (only 1-2 frames at 1 Hz). (v3.5.20)
const SCAN_DETECT_INTERVAL_MS   = 300; // ~3.3 samples/s → ~33 across a 10 s scan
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
const HEADING_CLUSTER_DEG       = 70; // headings ≤ this apart belong to the same screen (v3.5.27: widened from 30° to prevent splitting one screen across a pan; two screens on different walls are >70° apart)
const HEADING_MIN_CLUSTER_HITS  = 3;  // a cluster needs ≥ this many sightings to count (v3.5.27: raised from 2 to prevent orientation fluctuation from splitting one screen into two short clusters)
// Greedy 1-D clustering of headings on a circle. Returns the per-cluster sighting
// counts. Bridges flicker (consecutive pan samples are well under the threshold) but
// splits on the genuine blank-angle gap between two separated screens.
function clusterHeadingCounts(headings: number[], thresholdDeg: number): number[] {
  const xs = headings.filter(h => Number.isFinite(h)).sort((a, b) => a - b);
  if (xs.length === 0) return [];
  const clusters: number[] = [1];
  for (let i = 1; i < xs.length; i++) {
    if (xs[i] - xs[i - 1] > thresholdDeg) clusters.push(1);
    else clusters[clusters.length - 1]++;
  }
  // Circular merge: if the first and last clusters wrap within the threshold across
  // the 0°/360° seam, they're really one cluster.
  if (clusters.length > 1) {
    const wrapGap = 360 - xs[xs.length - 1] + xs[0];
    if (wrapGap <= thresholdDeg) {
      const last = clusters.pop()!;
      clusters[0] += last;
    }
  }
  return clusters;
}
// Lower bar used only to confirm the candidate is *present* on the primary camera
// during the scan. Deliberately lenient (vs. 0.65 for the multi-person threat) so a
// genuinely-seated candidate isn't falsely flagged "absent" on a few weak frames.
const SCAN_PERSON_PRESENCE_SCORE = 0.45;

// Human-readable label for a scan issue, given the COCO class, which camera saw it,
// and the peak per-frame count. Free-text — ScanIssuesPayload.label is a plain string.
function scanIssueLabel(cls: string, source: 'primary' | 'secondary', count: number): string {
  if (cls === 'person')
    return source === 'secondary' ? 'Someone is in the room' : 'Multiple people detected';
  if (cls === 'cell phone') return 'Mobile phone detected in room';
  if (cls === 'laptop')  return count > 1 ? `${count} screens detected simultaneously`  : 'Extra laptop detected';
  if (cls === 'tv')      return count > 1 ? `${count} screens detected simultaneously`  : 'TV / screen detected';
  if (cls === 'monitor') return count > 1 ? `${count} screens detected simultaneously` : 'Extra monitor detected';
  if (cls === 'screen_positions') return `Screen detected at ${count} separate positions — possible extra device`;
  return cls;
}

// Specific, actionable remediation for a detected scan issue — keyed off the
// human label so the candidate is told exactly what to fix (v3.5.17), instead of
// a generic "remove prohibited items".
function scanIssueAdvice(label: string): string {
  const l = label.toLowerCase();
  if (l.includes('someone') || l.includes('people'))
    return 'Make sure you are alone — ask anyone else to leave the room.';
  if (l.includes('phone') || l.includes('mobile'))
    return 'Remove any extra mobile phone from the room (only your paired phone is allowed).';
  if (l.includes('laptop') || l.includes('monitor') || l.includes('screen') || l.includes('tv'))
    return 'Only your exam computer is allowed — switch off or remove any extra laptop, monitor or TV.';
  if (l.includes('no candidate'))
    return 'Stay seated and keep your face in front of the laptop camera during the scan.';
  return 'Remove the flagged item, then retry the scan.';
}

// ── Exam flag config — thresholds are configurable here ───────────────────────
// `threshold` here is the DEFAULT limit; the examiner can override it per session
// on the face-check page (persisted to localStorage as the next default).
const FLAG_CONFIG: Record<ExamFlagType, { threshold: number; label: string; icon: string }> = {
  no_face:         { threshold: 5, label: 'No Face',           icon: '👤' },
  multi_face:      { threshold: 5, label: 'Multiple People',   icon: '👥' },
  mobile_detected: { threshold: 5, label: 'Mobile Detected',   icon: '📱' },
  laptop_detected: { threshold: 5, label: 'Extra Device',      icon: '💻' },
  tab_switch:      { threshold: 3, label: 'Tab Switch',        icon: '🔁' },
  looking_away:    { threshold: 5, label: 'Looking Away',      icon: '👀' },
};

// The flags that carry a termination limit, in display order.
const FLAG_TYPES: ExamFlagType[] = ['no_face', 'multi_face', 'mobile_detected', 'laptop_detected', 'tab_switch', 'looking_away'];
const FLAG_THRESHOLDS_LS_KEY = 'ef-thresholds-v1';

// Load per-flag limits, defaulting to the last values the examiner used (localStorage),
// falling back to the FLAG_CONFIG defaults. Clamped to a sane 1–99 range. (v3.5.19)
function loadFlagThresholds(): Record<ExamFlagType, number> {
  const out = Object.fromEntries(FLAG_TYPES.map(t => [t, FLAG_CONFIG[t].threshold])) as Record<ExamFlagType, number>;
  try {
    const raw = localStorage.getItem(FLAG_THRESHOLDS_LS_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<Record<ExamFlagType, number>>;
      for (const t of FLAG_TYPES) {
        const v = saved[t];
        if (typeof v === 'number' && v >= 1 && v <= 99) out[t] = Math.round(v);
      }
    }
  } catch { /* ignore malformed storage */ }
  return out;
}

// Debounce: same flag+source won't fire again within this window WHILE the
// condition is continuously present. The moment it clears for ≥ 2 consecutive
// ticks the debounce is deleted, so the NEXT occurrence is treated as a fresh
// violation — not suppressed by the previous event's 10-second window.
const EXAM_FLAG_DEBOUNCE_MS    = 10_000;
const FLAG_CLEAR_RESET_TICKS   = 2;  // consecutive "clear" frames before debounce resets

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
const ANGLE_EYERATIO_GAP       = 0.08; // min |eyeRatio_pri − eyeRatio_sec| to call it "different"
const ANGLE_SAMPLE_WINDOW      = 5;    // rolling buffer of recent angle samples
const ANGLE_MIN_SAMPLES        = 3;    // need this many before a verdict is trusted
const ANGLE_CONFIRM_TIMEOUT_MS = 9000; // if no verdict by now, stop blocking (don't deadlock)
const ANGLE_SAMPLE_INTERVAL_MS = 900;  // how often to take an angle sample

// ── Looking-away: left/right (yaw) + up/down (pitch) (v3.5.24) ────────────────
// Yaw magnitude on the primary camera that triggers a left/right "looking away".
const LOOKING_AWAY_YAW_THRESHOLD = 0.25;
// Pitch deviation from the candidate's calibrated forward baseline that triggers an
// up/down "looking away". Asymmetric: looking DOWN (reading notes/lap) is the common
// cheating pose and foreshortens strongly, so it needs less deviation than looking UP.
// Both are TUNABLE and surfaced in the debug panel ("pitch"). When no baseline has
// been captured yet, PITCH_BASELINE_DEFAULT stands in.
const LOOKING_AWAY_PITCH_DOWN_DELTA = 0.10; // pitch baseline − this → looking DOWN
const LOOKING_AWAY_PITCH_UP_DELTA   = 0.13; // pitch baseline + this → looking UP
const PITCH_BASELINE_DEFAULT        = 0.30; // nominal nose-below-eyes ratio, head-on
// Number of consecutive gaze samples past threshold before the alert/violation fires.
const LOOKING_AWAY_STREAK        = 2;

// ── "Facing the phone" guidance for the secondary (v3.5.18 / v3.5.21) ────────
// Decided by comparing how frontal the face looks in EACH camera. The phone sits
// to one side, so when the candidate faces the laptop the phone sees a profile;
// when they turn to the phone the phone sees them frontally while the laptop now
// sees a profile (or loses the face entirely). "Facing the phone" = phone view
// clearly more frontal than the laptop's, sustained past FACING_PHONE_MS.
const FACING_PHONE_MS      = 900;  // must persist this long before nudging (≈2 pose ticks)
// Frontal-vs-profile discrimination from the eye-span ratio (see readFacePose).
// A face counts as "frontal" once its inter-eye span is at least this fraction of
// the face-box width; below it the head is turned far enough to be a profile. This
// REPLACES the old raw-yaw test, which collapsed to ≈0 on a profile and so could
// not tell a profile from a frontal face. TUNABLE — surfaced in the debug panel
// ("eyeR") so it can be set against real values.
const FRONTAL_EYE_RATIO    = 0.20; // eye-span ÷ face-box width above which = frontal
const FRONTAL_RATIO_MARGIN = 0.05; // phone eyeRatio must beat the laptop's by this much

// ── Sustained-violation streaks (v3.5.25) ────────────────────────────────────
// The single biggest false-positive cause was a per-frame signal wired straight
// into the counter: one dropped WebRTC frame, or one COCO confidence dip below
// 0.55 while the person is plainly present, fired a violation. These streaks
// require a condition to hold for N consecutive 1 Hz ticks before it can count —
// a person clearly present never produces N misses in a row, so flicker is killed.
const NO_FACE_SUSTAIN_TICKS    = 5; // ~5 s of continuous absence before "no_face" counts
const MULTI_FACE_SUSTAIN_TICKS = 3; // ~3 s of a genuine 2nd person before "multi_face" counts
// "Multiple people" counts DISTINCT person boxes. COCO often emits several
// overlapping/duplicate boxes for one body (raised arm, torso split, reflection),
// so we de-duplicate by overlap before counting and use the project's stricter
// person-confidence floor (0.65) rather than 0.55.
const MULTI_FACE_MIN_SCORE     = 0.65; // person-confidence floor for multi-person counting
const PERSON_MERGE_IOU         = 0.30; // boxes overlapping more than this = same person
const PERSON_MERGE_CONTAIN     = 0.60; // a box this contained inside another = same person

/** Compute a normalised horizontal yaw from face-api FaceLandmarks68.
 *  Returns ≈ 0 for a frontal face, ± ~0.4+ for a strong profile view.
 *  Only the magnitude (Math.abs) is used in threshold checks. */
/** Compare two ImageData objects and return percentage of pixels that changed.
 *  Used to detect motion during 360° scan — if low motion, ask candidate to pan. */
function getFrameDifference(prev: ImageData | null, curr: ImageData): number {
  if (!prev) return 0;
  const prevData = prev.data;
  const currData = curr.data;
  let changedPixels = 0;
  const threshold = 30; // pixel difference threshold (0-255)

  for (let i = 0; i < currData.length; i += 4) {
    // Compare RGB channels (skip alpha), allow for lighting variations
    const r = Math.abs(currData[i]     - prevData[i]);
    const g = Math.abs(currData[i + 1] - prevData[i + 1]);
    const b = Math.abs(currData[i + 2] - prevData[i + 2]);
    if (r > threshold || g > threshold || b > threshold) {
      changedPixels++;
    }
  }

  return changedPixels / (currData.length / 4);
}

// ── Distinct-object counting via spatial de-duplication (v3.5.27) ──────────
// Generic helper: given predictions and a list of COCO classes, merge all boxes
// that overlap or are contained, counting only distinct ones. Unifies logic for
// person de-duplication (exam & scan phases) and screen de-duplication (scan).
// COCO-SSD frequently double-labels or double-boxes a single object — a raised
// arm on a person, or a screen labeled as both "laptop" AND "tv" — so raw counts
// are unreliable. This greedily merges overlapping boxes (largest first, dropping
// later ones that overlap/contain) and returns genuinely distinct objects.
function distinctObjectCount(preds: DetectedObject[], classes: string[], minScore: number): number {
  const boxes = preds
    .filter((p) => classes.includes(p.class) && p.score >= minScore)
    .map((p) => p.bbox as [number, number, number, number])
    .sort((a, b) => b[2] * b[3] - a[2] * a[3]); // largest area first
  const kept: Array<[number, number, number, number]> = [];
  for (const b of boxes) {
    const dup = kept.some((k) => boxIoU(k, b) > PERSON_MERGE_IOU
                              || containedFraction(b, k) > PERSON_MERGE_CONTAIN);
    if (!dup) kept.push(b);
  }
  return kept.length;
}

// Backward-compat alias: person de-duplication for exam-phase multi-face detection.
function distinctPersonCount(preds: DetectedObject[], minScore: number): number {
  return distinctObjectCount(preds, ['person'], minScore);
}

// Screen de-duplication for 360 scan: merges laptop + tv + monitor boxes via overlap.
function distinctScreenCount(preds: DetectedObject[], minScore: number): number {
  return distinctObjectCount(preds, ['laptop', 'tv', 'monitor'], minScore);
}
// Intersection-over-union of two [x, y, w, h] boxes.
function boxIoU(a: [number, number, number, number], b: [number, number, number, number]): number {
  const ix = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
  const iy = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  const inter = ix * iy;
  const union = a[2] * a[3] + b[2] * b[3] - inter;
  return union > 0 ? inter / union : 0;
}
// Fraction of box `inner` that lies inside box `outer`.
function containedFraction(inner: [number, number, number, number], outer: [number, number, number, number]): number {
  const ix = Math.max(0, Math.min(inner[0] + inner[2], outer[0] + outer[2]) - Math.max(inner[0], outer[0]));
  const iy = Math.max(0, Math.min(inner[1] + inner[3], outer[1] + outer[3]) - Math.max(inner[1], outer[1]));
  const innerArea = inner[2] * inner[3];
  return innerArea > 0 ? (ix * iy) / innerArea : 0;
}

// ── Robust head-pose readout (v3.5.21) ───────────────────────────────────────
// The raw nose-offset yaw above is UNRELIABLE for telling a profile from a frontal
// face: when the head turns, face-api places the occluded eye next to the visible
// one, so the inter-eye span collapses and the nose lands near the (now tiny)
// eye-midpoint → yaw ≈ 0. A strong profile therefore reads as "frontal" (yaw≈0).
// That single flaw corrupted BOTH the camera-angle check (a frontal + a profile
// looked like the same angle) and the facing-phone guidance (false both ways).
//
// `eyeRatio` = inter-eye span ÷ face-box width. This does NOT collapse: it is large
// head-on and shrinks monotonically as the head turns, so it cleanly separates a
// frontal face from a profile regardless of the noisy yaw.
// `pitch` (v3.5.24) = vertical offset of the nose tip below the eye line, divided
// by the face-box height. Used for up/down looking-away. Looking DOWN foreshortens
// the lower face so the nose tip rises toward the eyes → pitch shrinks; looking UP
// → nose tip drops away → pitch grows. Per-person baseline varies, so the exam
// looking-away check compares against a calibrated baseline (see pitchBaselineRef).
type FacePose = { yaw: number; pitch: number; eyeRatio: number; frontal: boolean };
function readFacePose(res: any): FacePose | null {
  if (!res || !res.landmarks) return null;
  const lm = res.landmarks;
  const leftPts  = lm.getLeftEye()  as Array<{ x: number; y: number }>;
  const rightPts = lm.getRightEye() as Array<{ x: number; y: number }>;
  const nosePts  = lm.getNose()     as Array<{ x: number; y: number }>;
  const lx   = leftPts.reduce((s, p) => s + p.x, 0)  / leftPts.length;
  const rx   = rightPts.reduce((s, p) => s + p.x, 0) / rightPts.length;
  const nx   = nosePts[nosePts.length - 1].x;
  const span = Math.abs(rx - lx);
  const yaw  = span < 5 ? 0 : (nx - (lx + rx) / 2) / span;
  const boxW = res.detection?.box?.width  ?? 0;
  const boxH = res.detection?.box?.height ?? 0;
  const eyeRatio = boxW > 0 ? span / boxW : 0;
  // Frontal-ness keyed on eyeRatio (the reliable signal), not the collapsing yaw.
  const frontal = eyeRatio >= FRONTAL_EYE_RATIO;
  // Pitch: nose tip (landmark 30 → getNose()[3], with a fallback) vs the eye line.
  const eyeMidY  = (leftPts.reduce((s, p) => s + p.y, 0) / leftPts.length
                  + rightPts.reduce((s, p) => s + p.y, 0) / rightPts.length) / 2;
  const noseTip  = nosePts[3] ?? nosePts[nosePts.length - 1];
  const pitch    = boxH > 0 ? (noseTip.y - eyeMidY) / boxH : 0;
  return { yaw, pitch, eyeRatio, frontal };
}

// Format a yaw value (or null) for the debug overlay.
function fmtYaw(v: number | null): string {
  return v === null ? '—' : v.toFixed(3);
}

// Human phrasing for a looking-away direction (v3.5.24).
function lookAwayLabel(dir: LookAwayDirection | null | undefined): string {
  switch (dir) {
    case 'left':  return 'looking left';
    case 'right': return 'looking right';
    case 'up':    return 'looking up';
    case 'down':  return 'looking down';
    default:      return 'looking away';
  }
}

interface FlagStatus   { count: number; threshold: number; remaining: number; }
interface FlagSnapshot { ts: number; frame: string; source: 'primary' | 'secondary'; }

// Matches @tensorflow-models/coco-ssd DetectedObject
interface DetectedObject {
  class: string;
  score: number;
  bbox: [number, number, number, number];
}

type RtcState = 'idle' | 'connecting' | 'connected' | 'failed';

function detectRole(): Extract<DeviceRole, 'primary' | 'secondary'> {
  const p = new URLSearchParams(window.location.search);
  if (p.get('sid') && p.get('tok')) return 'secondary';
  if (p.get('role') === 'secondary') return 'secondary';
  if (window.innerWidth <= 768) return 'secondary';
  if (window.matchMedia('(display-mode: standalone)').matches) return 'secondary';
  return 'primary';
}

function getSupportedMimeType(): string {
  const types = [
    'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',      'video/webm;codecs=vp8',
    'video/webm',
  ];
  return types.find(t => MediaRecorder.isTypeSupported(t)) ?? '';
}

function startChunkedRecorder(
  stream: MediaStream,
  onChunk: (buf: ArrayBuffer, index: number) => void,
  intervalMs = 10_000,
): MediaRecorder {
  const mimeType = getSupportedMimeType();
  const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  let idx = 0;
  rec.ondataavailable = async (e) => {
    if (e.data.size > 0) onChunk(await e.data.arrayBuffer(), idx++);
  };
  rec.start(intervalMs);
  return rec;
}

function captureVideoFrame(video: HTMLVideoElement): string | null {
  if (!video || video.readyState < 2 || video.videoWidth === 0) return null;
  try {
    const c = document.createElement('canvas');
    c.width  = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext('2d')?.drawImage(video, 0, 0);
    return c.toDataURL('image/jpeg', 0.75);
  } catch { return null; }
}

function captureVideoFrameWithBoxes(
  video: HTMLVideoElement,
  preds: DetectedObject[],
  withBoxes: boolean,
): string | null {
  if (!video || video.readyState < 2 || video.videoWidth === 0) return null;
  try {
    const c   = document.createElement('canvas');
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    c.width  = video.videoWidth;
    c.height = video.videoHeight;
    ctx.drawImage(video, 0, 0);
    if (withBoxes && preds.length > 0) {
      for (const p of preds) {
        const [x, y, w, h] = p.bbox;
        const col = p.class === 'cell phone' ? '#e74c3c'
                  : p.class === 'person'      ? '#2ecc71'
                  :                             '#f39c12';
        ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.strokeRect(x, y, w, h);
        ctx.fillStyle = col; ctx.font = 'bold 12px monospace';
        ctx.fillText(`${p.class} ${Math.round(p.score * 100)}%`, x + 3, y + 14);
      }
    }
    return c.toDataURL('image/jpeg', 0.75);
  } catch { return null; }
}

function drawBoxes(canvas: HTMLCanvasElement, video: HTMLVideoElement, preds: DetectedObject[]): void {
  const { videoWidth: w, videoHeight: h } = video;
  if (!w || !h) return;
  canvas.width  = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, w, h);
  for (const p of preds) {
    if (p.score < 0.35) continue;
    const [x, y, bw, bh] = p.bbox;
    const isThreat = ['cell phone','laptop','tv','monitor'].includes(p.class);
    const isPerson = p.class === 'person';
    ctx.strokeStyle = isThreat ? '#ef4444' : isPerson ? '#4cc9f0' : '#64748b';
    ctx.lineWidth   = isThreat ? 3 : 2;
    ctx.strokeRect(x, y, bw, bh);
    ctx.fillStyle = isThreat ? '#ef4444' : isPerson ? '#4cc9f0' : '#64748b';
    ctx.font = 'bold 13px monospace';
    ctx.fillText(`${p.class} ${Math.round(p.score * 100)}%`, x + 2, y > 16 ? y - 4 : y + bh + 14);
  }
}

async function answerOffer(
  pc: RTCPeerConnection,
  sdp: RTCSessionDescriptionInit,
  socket: Socket,
  sessionId: string,
): Promise<void> {
  await pc.setRemoteDescription(new RTCSessionDescription(sdp));
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  socket.emit(SocketEvents.RTC_ANSWER, { sessionId, sdp: pc.localDescription! } as RtcAnswerPayload);
}

// ─── Sify logo ─────────────────────────────────────────────────────────────────
function SifyLogo() {
  return (
    <span className="sify-logo">
      <span className="sify-logo__sify">sify</span>
      <span className="sify-logo__sep"> </span>
      <span className="sify-logo__360">360°</span>
      <span className="sify-logo__sep"> </span>
      <span className="sify-logo__proctor">Proctor</span>
    </span>
  );
}

// ─── PWA "Check for updates" button ────────────────────────────────────────────
// Pattern adapted from C:\Apache24\htdocs\mynote (app.js → checkForUpdates +
// SW registration listeners). Uses the raw service-worker API so it works
// regardless of the build tool (vite-plugin-pwa's autoUpdate still cooperates
// — calling reg.update() triggers the same fetch + install + activate cycle).
//
//  - Icon flips from 🔄 → 🆕 when a new SW is already waiting.
//  - Tap with no waiting SW → reg.update(); reports "up to date" if nothing new.
//  - Tap with a waiting SW → postMessage SKIP_WAITING → controllerchange fires
//    → page reloads with the new bundle.
//  - In dev (no SW registered) the button no-ops with a friendly toast.
function UpdateButton() {
  const [updateReady, setUpdateReady] = useState(false);
  const [busy,        setBusy]        = useState(false);
  const [toastMsg,    setToastMsg]    = useState<string | null>(null);
  const regRef     = useRef<ServiceWorkerRegistration | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToastMsg(msg);
    toastTimer.current = setTimeout(() => setToastMsg(null), 3000);
  }, []);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    let cancelled  = false;
    let reloaded   = false;

    const markReady = () => {
      // Only flip the badge if a controller is already serving the page — i.e.
      // the new SW is genuinely a *replacement*, not the very first install.
      if (!cancelled && navigator.serviceWorker.controller) setUpdateReady(true);
    };

    navigator.serviceWorker.getRegistration().then((reg) => {
      if (cancelled || !reg) return;
      regRef.current = reg;
      if (reg.waiting) markReady();
      reg.addEventListener('updatefound', () => {
        const sw = reg.installing;
        if (!sw) return;
        sw.addEventListener('statechange', () => {
          if (sw.state === 'installed') markReady();
        });
      });
    });

    // controllerchange fires after the new SW claims the page (post-skipWaiting).
    const onCtrlChange = () => {
      if (reloaded) return;
      reloaded = true;
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', onCtrlChange);

    return () => {
      cancelled = true;
      navigator.serviceWorker.removeEventListener('controllerchange', onCtrlChange);
    };
  }, []);

  const onClick = useCallback(async () => {
    if (busy) return;
    if (!('serviceWorker' in navigator)) { showToast('Updates not supported in this browser'); return; }
    setBusy(true);
    try {
      const reg = regRef.current ?? (await navigator.serviceWorker.getRegistration()) ?? null;
      if (!reg) { showToast('Service worker not registered'); return; }
      regRef.current = reg;

      // Already waiting — apply it.
      if (reg.waiting) {
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        showToast('Applying update…');
        return; // controllerchange handler will reload
      }

      showToast('Checking for updates…');
      try { await reg.update(); }
      catch { showToast('Could not reach server — try again later'); return; }

      // If reg.update found something new, it is now installing. Wait for it.
      if (reg.installing) {
        await new Promise<void>((resolve) => {
          const sw = reg.installing!;
          const done = () => { sw.removeEventListener('statechange', onChange); resolve(); };
          const onChange = () => {
            if (sw.state === 'installed' || sw.state === 'activated' || sw.state === 'redundant') done();
          };
          sw.addEventListener('statechange', onChange);
          setTimeout(done, 8000); // safety timeout
        });
      }

      // After the install settles, re-read .waiting. TS's earlier `if (reg.waiting)`
      // branch (with return) narrowed the type at this point — bypass that by
      // bouncing through a fresh registration handle.
      const freshReg = await navigator.serviceWorker.getRegistration();
      const waitingAfter = freshReg?.waiting;
      if (waitingAfter) {
        waitingAfter.postMessage({ type: 'SKIP_WAITING' });
        showToast('Update found — applying…');
      } else {
        showToast("You're on the latest version");
      }
    } finally {
      setBusy(false);
    }
  }, [busy, showToast]);

  const title = updateReady ? 'Update available — tap to apply' : 'Check for updates';
  return (
    <>
      <button
        type="button"
        className={`update-btn ${updateReady ? 'update-btn--ready' : ''}`}
        onClick={onClick}
        disabled={busy}
        title={title}
        aria-label={title}
      >
        <span className="update-btn__icon" aria-hidden>{updateReady ? '🆕' : '🔄'}</span>
      </button>
      {toastMsg && <div className="update-toast" role="status">{toastMsg}</div>}
    </>
  );
}

// ─── Step bar ──────────────────────────────────────────────────────────────────
const STEPS    = ['Pair Mobile', '360° Scan', 'AI Check', 'Face Check', 'Take Exam'];
const STEP_MAP: Record<string, number> = {
  idle: -1, loading: -1, waiting: 0,
  paired: 1, scanning: 1, processing: 2,
  scan_issues: 2, front_cam: 3, ready: 4, exam: 4, frozen: -1, terminated: -1,
};

function StepBar({ current }: { current: string }) {
  const active = STEP_MAP[current] ?? -1;
  return (
    <div className="step-bar">
      {STEPS.map((label, i) => (
        <div key={label}
          className={`step-bar__item ${i < active ? 'step-bar__item--done' : i === active ? 'step-bar__item--active' : ''}`}
        >
          <div className="step-bar__dot">{i < active ? '✓' : i + 1}</div>
          <span className="step-bar__label">{label}</span>
        </div>
      ))}
    </div>
  );
}

// ─── Primary view ──────────────────────────────────────────────────────────────
type PrimaryState =
  | 'idle' | 'loading' | 'waiting' | 'paired'
  | 'scanning' | 'processing' | 'scan_issues'
  | 'front_cam' | 'ready' | 'exam'
  | 'frozen' | 'terminated' | 'error';

function PrimaryView() {
  const [state,         setState]         = useState<PrimaryState>('idle');
  const [sessionId,     setSessionId]     = useState<string | null>(null);
  const [qrDataUrl,     setQrDataUrl]     = useState<string | null>(null);
  const [secondaryUrl,  setSecondaryUrl]  = useState<string | null>(null);
  const [repairReason,  setRepairReason]  = useState<UnpairReason>('network_drop');
  const [repairNotes,   setRepairNotes]   = useState('');
  const [rtcState,      setRtcState]      = useState<RtcState>('idle');
  const [hasRemote,     setHasRemote]     = useState(false);
  const [scanIssues,    setScanIssues]    = useState<ScanIssuesPayload | null>(null);
  const [faceCount,     setFaceCount]     = useState(0);
  const [faceStreak,    setFaceStreak]    = useState(0);
  const [examEnabled,   setExamEnabled]   = useState(false);  // both cameras confirmed
  const [flagStatuses,  setFlagStatuses]  = useState<Partial<Record<ExamFlagType, FlagStatus>>>({});
  const [flagSnapshots, setFlagSnapshots] = useState<Partial<Record<ExamFlagType, FlagSnapshot[]>>>({});
  const [expandedFlag,  setExpandedFlag]  = useState<ExamFlagType | null>(null);
  const [activeAlert,   setActiveAlert]   = useState<string | null>(null);
  const [aiReady,       setAiReady]       = useState(false);  // TF.js model loaded
  const [angleOk,       setAngleOk]       = useState<boolean | null>(null); // null=not yet checked
  const [angleConfirmed, setAngleConfirmed] = useState(false); // examiner confirmed angle before starting exam
  const [lookingAway,   setLookingAway]   = useState(false);
  const [lookingAwayDir, setLookingAwayDir] = useState<LookAwayDirection | null>(null); // L/R/U/D
  // v3.5.14 — debug overlay: live face-yaw readouts for both cameras, for tuning thresholds.
  const [debug,         setDebug]         = useState(false);
  const [debugFlag,     setDebugFlag]     = useState<'angle' | ExamFlagType>('angle');
  const [debugVals,     setDebugVals]     = useState<{ pYaw: number | null; sYaw: number | null; diff: number | null; facing: boolean | null; pEyeR: number | null; sEyeR: number | null; pFrontal: boolean | null; sFrontal: boolean | null; pPitch: number | null; pitchBase: number | null }>({ pYaw: null, sYaw: null, diff: null, facing: null, pEyeR: null, sEyeR: null, pFrontal: null, sFrontal: null, pPitch: null, pitchBase: null });
  // v3.5.19 — editable per-flag termination limits (default = last-used / FLAG_CONFIG).
  const [flagThresholds, setFlagThresholds] = useState<Record<ExamFlagType, number>>(loadFlagThresholds);

  const socketRef         = useRef<Socket | null>(null);
  const primaryTokenRef   = useRef<string | null>(null);
  const sessionIdRef      = useRef<string | null>(null);
  const stateRef          = useRef<PrimaryState>('idle');
  const localVideoRef     = useRef<HTMLVideoElement>(null);
  const remoteVideoRef    = useRef<HTMLVideoElement>(null);
  const localCanvasRef    = useRef<HTMLCanvasElement>(null);
  const remoteCanvasRef   = useRef<HTMLCanvasElement>(null);
  const pcRef             = useRef<RTCPeerConnection | null>(null);
  const localStreamRef    = useRef<MediaStream | null>(null);
  const recorderRef       = useRef<MediaRecorder | null>(null);
  const detectionRef      = useRef<ReturnType<typeof setInterval> | null>(null);
  const scanDetectRef     = useRef<ReturnType<typeof setInterval> | null>(null); // fast scan-only loop
  const scanBusyRef       = useRef(false); // guards against overlapping scan inferences
  const lastFlagRef       = useRef<Record<string, number>>({});
  const flagClearRef      = useRef<Record<string, number>>({}); // consecutive clear ticks per flag key
  // Sustained-violation streaks (v3.5.25): consecutive ticks the condition has held,
  // keyed by source. A flag only counts once its streak crosses the *_SUSTAIN_TICKS
  // bar, so a single bad frame can never increment the termination counter.
  const noFaceStreakRef    = useRef<Record<string, number>>({});
  const multiFaceStreakRef = useRef<Record<string, number>>({});
  const scanDetectionsRef = useRef<Array<{ label: string; confidence: number; source: 'primary' | 'secondary'; frame: string | null; count: number }>>([]);
  // Primary-camera presence tracking during the scan — used to flag "no candidate".
  const scanPrimaryFramesRef       = useRef(0); // total primary frames processed
  const scanPrimaryPersonFramesRef = useRef(0); // frames where ≥1 person was present
  // Screen tracking during the scan — detects screens at different room positions
  // by clustering each sighting's PAN HEADING (v3.5.23). `sightings` holds the
  // heading (deg) of every frame a screen was seen at; aggregation clusters them.
  const newScreenWindow = () => ({
    sightings: [] as number[], // pan heading (deg) at each frame a screen was seen
    peakSimul: 0,              // max combined screen count in any single frame
    peakFrames: 0,             // frames where combined count ≥ 2
    bestFrame: null as string | null,
    bestScore: 0,
  });
  const scanScreenWindowRef = useRef(newScreenWindow());
  // Latest pan heading streamed from the phone, and whether ANY arrived this scan.
  const scanHeadingRef     = useRef<number | null>(null);
  const scanHeadingSeenRef = useRef(false);
  const faceStreakRef        = useRef(0);
  const alertTimerRef        = useRef<ReturnType<typeof setTimeout> | null>(null);
  const faceApiRef           = useRef<any>(null);
  const debugRef             = useRef(false); // mirror of `debug` so the detection loop reads it live
  const flagThresholdsRef    = useRef(flagThresholds); // live mirror for the detection loop / tab handler
  const facingPhoneRef       = useRef(false);          // true while candidate is facing the phone
  const angleOkRef           = useRef<boolean | null>(null);
  const lastAngleCheckRef    = useRef<number>(0);
  const angleSamplesRef      = useRef<boolean[]>([]); // rolling "different angle?" samples
  const angleConfirmStartRef = useRef<number>(0);     // when angle sampling began (timeout fallback)
  const lookingAwayStreakRef = useRef(0);
  const lookingAwayActiveRef = useRef(false);
  const lookingAwayDirRef    = useRef<LookAwayDirection | null>(null); // current away direction
  const pitchBaselineRef     = useRef<number | null>(null);            // calibrated forward pitch
  const scanTimeoutRef       = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Secondary-device guidance (v3.5.12): track facing-phone duration + last sent hint.
  const secFacingSinceRef    = useRef(0);   // when the candidate started facing the phone
  const lastSecHintRef       = useRef<'no_face' | 'facing_phone' | 'ok'>('ok');
  const lastSecAngleWarnRef  = useRef(false); // last angleWarn value sent to secondary
  const lastPPoseRef       = useRef<FacePose | null>(null); // last primary (laptop) head pose
  const lastSPoseRef       = useRef<FacePose | null>(null); // last secondary (phone) head pose
  const lastYawTimeRef     = useRef(0);                     // when those poses were captured
  const terminatingFlagRef = useRef<ExamFlagType | null>(null); // flag that hit 0 remaining

  useEffect(() => { sessionIdRef.current = sessionId; }, [sessionId]);
  useEffect(() => { stateRef.current = state; }, [state]);
  // Reset angle-confirmed gate whenever we leave the ready state (face lost, scan retry, etc.)
  useEffect(() => { if (state !== 'ready') setAngleConfirmed(false); }, [state]);
  useEffect(() => { angleOkRef.current = angleOk; }, [angleOk]);
  useEffect(() => { debugRef.current = debug; }, [debug]);
  useEffect(() => {
    flagThresholdsRef.current = flagThresholds;
    try { localStorage.setItem(FLAG_THRESHOLDS_LS_KEY, JSON.stringify(flagThresholds)); } catch { /* ignore */ }
  }, [flagThresholds]);

  // ── v3.5: tab/window blur detection during the exam ────────────────────────
  // Fires `tab_switch` exam flag if candidate switches tabs/windows during exam.
  // Debounce via lastFlagRef matches the same 10s window used for other flags.
  useEffect(() => {
    if (state !== 'exam') return;
    const handleBlur = () => {
      // visibilitychange fires for both hide and show; ignore the "shown" case
      if (document.visibilityState === 'visible' && !document.hidden) return;
      const sid = sessionIdRef.current;
      const sock = socketRef.current;
      if (!sid || !sock) return;
      const now = Date.now();
      const key = 'ef-tab_switch-primary';
      if (now - (lastFlagRef.current[key] ?? 0) < EXAM_FLAG_DEBOUNCE_MS) return;
      lastFlagRef.current[key] = now;
      const tabFrame = localVideoRef.current
        ? captureVideoFrameWithBoxes(localVideoRef.current, [], false) : null;
      if (tabFrame) {
        setFlagSnapshots(prev => {
          const snaps = prev['tab_switch'] ?? [];
          return { ...prev, tab_switch: [...snaps, { ts: now, frame: tabFrame, source: 'primary' as const }].slice(-8) };
        });
      }
      sock.emit(SocketEvents.EXAM_FLAG, {
        sessionId: sid,
        flagType: 'tab_switch',
        source: 'primary',
        threshold: flagThresholdsRef.current.tab_switch,
        ts: now,
      } as ExamFlagPayload);
    };
    window.addEventListener('blur', handleBlur);
    document.addEventListener('visibilitychange', handleBlur);
    return () => {
      window.removeEventListener('blur', handleBlur);
      document.removeEventListener('visibilitychange', handleBlur);
    };
  }, [state]);

  // ── v3.5.6: scan-stuck recovery ───────────────────────────────────────────
  // If ROOM_SCAN_DONE never arrives (upload stalled on mobile, network drop),
  // primary stays in 'scanning' forever with no exit. Auto-reset to 'paired'
  // after 45 s so the examiner can click "Start 360° Room Scan" again.
  // The manual Cancel button in the scanning UI provides an instant escape.
  useEffect(() => {
    if (state !== 'scanning') {
      if (scanTimeoutRef.current) { clearTimeout(scanTimeoutRef.current); scanTimeoutRef.current = null; }
      return;
    }
    scanTimeoutRef.current = setTimeout(() => {
      scanTimeoutRef.current = null;
      scanDetectionsRef.current = []; scanScreenWindowRef.current = newScreenWindow();
      showAlert('Scan upload timed out — tap "Start 360° Room Scan" to retry', 8000);
      setState('paired');
    }, 45_000);
    return () => {
      if (scanTimeoutRef.current) { clearTimeout(scanTimeoutRef.current); scanTimeoutRef.current = null; }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  const showAlert = useCallback((msg: string, durationMs = 6000) => {
    setActiveAlert(msg);
    if (alertTimerRef.current) clearTimeout(alertTimerRef.current);
    alertTimerRef.current = setTimeout(() => setActiveAlert(null), durationMs);
  }, []);

  const cleanupWebRTC = useCallback(() => {
    if (pcRef.current)          { pcRef.current.close(); pcRef.current = null; }
    if (localStreamRef.current) { localStreamRef.current.getTracks().forEach(t => t.stop()); localStreamRef.current = null; }
    if (detectionRef.current)   { clearInterval(detectionRef.current); detectionRef.current = null; }
    if (scanDetectRef.current)  { clearInterval(scanDetectRef.current); scanDetectRef.current = null; }
    if (recorderRef.current)    { recorderRef.current.state !== 'inactive' && recorderRef.current.stop(); recorderRef.current = null; }
    if (localVideoRef.current)  localVideoRef.current.srcObject  = null;
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null;
    setRtcState('idle'); setHasRemote(false); setActiveAlert(null);
  }, []);

  // ── Socket setup ────────────────────────────────────────────────────────────
  useEffect(() => {
    const socket = createSocket('primary');
    socketRef.current = socket;

    socket.on('connect', () => {
      const token = primaryTokenRef.current;
      if (token) socket.emit(SocketEvents.SESSION_JOIN, { token } as SessionJoinPayload);
    });

    socket.on(SocketEvents.SESSION_PAIRED, (_p: SessionPairedPayload) => {
      setState(prev => prev === 'waiting' ? 'paired' : prev);
    });

    socket.on(SocketEvents.SESSION_UNPAIRED, (_p: SessionUnpairedPayload) => {
      setState('frozen');
    });

    socket.on(SocketEvents.ROOM_SCAN_DONE, () => {
      if (stateRef.current === 'scanning') setState('processing');
    });

    // Pan-heading stream from the phone during the 360° scan (v3.5.23). Cache the
    // latest value so runScanDetection can tag each screen sighting with the angle
    // it was seen at; flag that real heading data is flowing so the cross-position
    // check runs (vs. falling back to single-frame detection only).
    socket.on(SocketEvents.SESSION_SCAN_HEADING, (p: ScanHeadingPayload) => {
      if (stateRef.current !== 'scanning') return;
      scanHeadingRef.current = p.heading;
      scanHeadingSeenRef.current = true;
    });

    socket.on(SocketEvents.RTC_ANSWER, async (payload: RtcAnswerPayload) => {
      if (!pcRef.current) return;
      try { await pcRef.current.setRemoteDescription(new RTCSessionDescription(payload.sdp)); }
      catch (err) { console.error('[primary] RTC answer:', err); }
    });

    socket.on(SocketEvents.RTC_ICE, async (payload: RtcIcePayload) => {
      if (!pcRef.current || !payload.candidate) return;
      try { await pcRef.current.addIceCandidate(new RTCIceCandidate(payload.candidate)); }
      catch { /* stale */ }
    });

    // ── Exam flag acknowledgment ─────────────────────────────────────────────
    socket.on(SocketEvents.EXAM_FLAG_ACK, (p: ExamFlagAckPayload) => {
      setFlagStatuses(prev => ({
        ...prev,
        [p.flagType]: { count: p.count, threshold: p.threshold, remaining: p.remaining },
      }));
      if (p.remaining === 0) terminatingFlagRef.current = p.flagType;
      const cfg = FLAG_CONFIG[p.flagType];
      showAlert(`${cfg.icon} ${cfg.label} — Warning ${p.count}/${p.threshold} · ${p.remaining} remaining`);
    });

    // ── Session terminated by server ─────────────────────────────────────────
    socket.on(SocketEvents.SESSION_CLOSED, (_p: SessionClosedPayload) => {
      setState('terminated');
    });

    return () => { socket.removeAllListeners(); socket.disconnect(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── WebRTC: start when paired, stay alive through all active states ─────────
  const webrtcActiveState = ['paired','scanning','processing','scan_issues','front_cam','ready','exam'].includes(state);

  useEffect(() => {
    if (!webrtcActiveState) { cleanupWebRTC(); return; }
    let cancelled = false;
    (async () => {
      const sid = sessionIdRef.current;
      if (!sid) return;
      setRtcState('connecting');
      let localStream: MediaStream;
      try {
        localStream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 480 } }, audio: false,
        });
      } catch { localStream = new MediaStream(); }
      if (cancelled) { localStream.getTracks().forEach(t => t.stop()); return; }
      localStreamRef.current = localStream;
      if (localVideoRef.current && localStream.getTracks().length > 0)
        localVideoRef.current.srcObject = localStream;

      if (localStream.getTracks().length > 0) {
        recorderRef.current = startChunkedRecorder(localStream, async (chunk, index) => {
          socketRef.current?.emit(SocketEvents.RECORDING_CHUNK, {
            sessionId: sid, role: 'primary', chunkIndex: index, chunk, ts: Date.now(),
          } as RecordingChunkPayload);
        });
      }

      const pc = new RTCPeerConnection(RTC_CONFIG);
      pcRef.current = pc;
      localStream.getTracks().forEach(t => pc.addTrack(t, localStream));

      pc.onicecandidate = (e) => {
        if (e.candidate && socketRef.current)
          socketRef.current.emit(SocketEvents.RTC_ICE, { sessionId: sid, candidate: e.candidate.toJSON() } as RtcIcePayload);
      };
      pc.onconnectionstatechange = () => {
        const s = pc.connectionState;
        if (s === 'connected')    setRtcState('connected');
        if (s === 'connecting')   setRtcState('connecting');
        if (s === 'disconnected') setRtcState('connecting');
        if (s === 'failed') {
          setRtcState('failed');
          const currentSid = sessionIdRef.current;
          if (currentSid) {
            pc.createOffer({ iceRestart: true }).then(offer => {
              pc.setLocalDescription(offer);
              socketRef.current?.emit(SocketEvents.RTC_OFFER, {
                sessionId: currentSid, sdp: pc.localDescription!,
              } as RtcOfferPayload);
            }).catch(console.error);
          }
        }
      };
      pc.ontrack = (e) => {
        if (remoteVideoRef.current) remoteVideoRef.current.srcObject = e.streams[0];
        setHasRemote(true);
      };

      const offer = await pc.createOffer({ offerToReceiveVideo: true, offerToReceiveAudio: false });
      await pc.setLocalDescription(offer);
      if (cancelled) { pc.close(); return; }

      await new Promise<void>(resolve => {
        if (pc.iceGatheringState === 'complete') { resolve(); return; }
        const check = () => { if (pc.iceGatheringState === 'complete') { pc.removeEventListener('icegatheringstatechange', check); resolve(); } };
        pc.addEventListener('icegatheringstatechange', check);
        setTimeout(resolve, 3000);
      });
      if (cancelled) { pc.close(); return; }

      socketRef.current?.emit(SocketEvents.RTC_OFFER, { sessionId: sid, sdp: pc.localDescription! } as RtcOfferPayload);
    })();
    return () => { cancelled = true; cleanupWebRTC(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [webrtcActiveState, cleanupWebRTC]);

  // ── AI detection ────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!webrtcActiveState) return;
    let cancelled = false;

    (async () => {
      try {
        const tf       = await import('@tensorflow/tfjs');
        await tf.ready();
        const cocoSsd  = await import('@tensorflow-models/coco-ssd');
        // Load weights from our own server — no Google CDN dependency
        const model    = await cocoSsd.load({
          base: 'lite_mobilenet_v2',
          modelUrl: `${window.location.origin}/360poc/models/ssd/model.json`,
        });

        // Load face-api (TinyFaceDetector + 68-landmark tiny model) for
        // angle-check and looking-away detection. Self-hosted, ~270 KB total.
        const faceapi  = await import('@vladmandic/face-api');
        const faBase   = `${window.location.origin}/360poc/models/face_api`;
        await faceapi.nets.tinyFaceDetector.loadFromUri(faBase);
        await faceapi.nets.faceLandmark68TinyNet.loadFromUri(faBase);
        faceApiRef.current = faceapi;

        if (cancelled) return;
        setAiReady(true);

        const countInPreds = (preds: DetectedObject[], cls: string, minScore = 0.35) =>
          preds.filter(p => p.class === cls && p.score >= minScore).length;

        const scanScoreFor = (cls: string) => SCAN_THREAT_MIN_SCORE[cls] ?? SCAN_THREAT_DEFAULT_SCORE;

        // combinedCount overrides the per-class count (use when reporting combined screen totals).
        const addScanThreat = (cls: string, src: 'primary' | 'secondary', preds: DetectedObject[], combinedCount?: number) => {
          const minScore = scanScoreFor(cls);
          const matches  = preds.filter(p => p.class === cls && p.score >= minScore);
          if (matches.length === 0) return;
          const best  = matches.reduce((a, b) => (b.score > a.score ? b : a));
          const video = src === 'primary' ? localVideoRef.current : remoteVideoRef.current;
          const frame = video ? captureVideoFrame(video) : null;
          scanDetectionsRef.current.push({ label: cls, confidence: best.score, source: src, frame, count: combinedCount ?? matches.length });
        };

        const emitExamFlag = (
          flagType: ExamFlagType,
          source: 'primary' | 'secondary',
          now: number,
          video?: HTMLVideoElement | null,
          preds?: DetectedObject[],
        ) => {
          const sid = sessionIdRef.current;
          if (!sid) return;
          const key = `ef-${flagType}-${source}`;
          if (now - (lastFlagRef.current[key] ?? 0) < EXAM_FLAG_DEBOUNCE_MS) return;
          lastFlagRef.current[key] = now;
          if (video) {
            const frame = captureVideoFrameWithBoxes(video, preds ?? [], debugRef.current);
            if (frame) {
              setFlagSnapshots(prev => {
                const snaps = prev[flagType] ?? [];
                return { ...prev, [flagType]: [...snaps, { ts: now, frame, source }].slice(-8) };
              });
            }
          }
          socketRef.current?.emit(SocketEvents.EXAM_FLAG, {
            sessionId: sid,
            flagType,
            source,
            threshold: flagThresholdsRef.current[flagType],
            ts: now,
          } as ExamFlagPayload);
        };

        // Wraps emitExamFlag with clear-streak tracking.
        // • conditionActive=true  → emit (subject to debounce), reset clear streak.
        // • conditionActive=false → increment clear streak; once ≥ FLAG_CLEAR_RESET_TICKS
        //   the debounce key is deleted so the NEXT occurrence fires as a fresh violation.
        const checkFlag = (
          flagType: ExamFlagType,
          source: 'primary' | 'secondary',
          conditionActive: boolean,
          now: number,
          video?: HTMLVideoElement | null,
          preds?: DetectedObject[],
        ) => {
          const key = `ef-${flagType}-${source}`;
          if (!conditionActive) {
            const streak = (flagClearRef.current[key] ?? 0) + 1;
            flagClearRef.current[key] = streak;
            if (streak >= FLAG_CLEAR_RESET_TICKS) {
              delete lastFlagRef.current[key]; // debounce reset — next occurrence is fresh
            }
          } else {
            flagClearRef.current[key] = 0;
            emitExamFlag(flagType, source, now, video, preds);
          }
        };

        // ── 360°-scan detection pass (v3.5.20) ─────────────────────────────────
        // Runs on its own fast cadence (SCAN_DETECT_INTERVAL_MS) so a screen that
        // only sweeps past the room camera for ~1 s is still sampled in several
        // frames. At the old 1 Hz cadence a laptop at a different position landed
        // in just 1-2 frames and the window tracker couldn't separate it from the
        // first — so a second laptop seen mid-pan was missed. Populates the same
        // refs the aggregator reads, so scan-results handling is unchanged.
        const runScanDetection = async () => {
          const scanDet: Partial<Record<'primary' | 'secondary', DetectedObject[]>> = {};
          for (const [src, video, canvas] of [
            ['primary',   localVideoRef.current,  localCanvasRef.current],
            ['secondary', remoteVideoRef.current, remoteCanvasRef.current],
          ] as Array<['primary' | 'secondary', HTMLVideoElement | null, HTMLCanvasElement | null]>) {
            if (!video || video.readyState < 2 || video.videoWidth === 0) continue;
            try {
              const preds = (await model.detect(video)) as DetectedObject[];
              if (canvas) drawBoxes(canvas, video, preds);
              scanDet[src] = preds;
            } catch { /* single frame error */ }
          }

          // PRIMARY camera (laptop webcam facing the seated candidate).
          // During scan: track presence (for "candidate must be seated" check) but
          // do NOT flag person threats — mirrors, reflections, the candidate's own
          // body are expected. (v3.5.27)
          const primaryPreds = scanDet['primary'];
          if (primaryPreds) {
            scanPrimaryFramesRef.current++;
            if (countInPreds(primaryPreds, 'person', SCAN_PERSON_PRESENCE_SCORE) >= 1)
              scanPrimaryPersonFramesRef.current++;
            // Removed: addScanThreat('person', ...) — don't flag person threats during scan.
            // Removed: screen threats on primary — primary is facing the candidate, not room scan.
          }

          // SECONDARY camera (phone rear cam scanning the room) — two-layer screens.
          // During scan: only screen threats count. No person or phone threats — the scanner
          // sweeps across themselves, mirrors, photos, etc. The exam-phase multi-face check
          // (with de-dup + persistence) is the real safeguard. (v3.5.27)
          const secondaryPreds = scanDet['secondary'];
          if (secondaryPreds) {
            // Removed: addScanThreat('cell phone', ...) — don't flag phones during scan.
            // Removed: addScanThreat('person', ...) — reflections, mirrors, candidate's arm, etc.

            // Screen detection: Layer 1 (simultaneous distinct screens) + Layer 2 (positions).
            // Use distinct de-duped count (merges laptop+tv+monitor boxes) so one screen
            // labeled as both "laptop" and "tv" counts as one, not two. (v3.5.27)
            const distinctScreens = distinctScreenCount(secondaryPreds, MULTI_FACE_MIN_SCORE); // reuse the higher 0.65 threshold

            // Layer 2: heading-tagged sightings (runs every frame, no threshold guard).
            // Each frame a screen is visible, record the phone's current pan heading.
            // Aggregation clusters these by angle so a single dwelled-on screen forms
            // one cluster, two separated screens form two. (v3.5.23, hardened v3.5.27)
            const sw = scanScreenWindowRef.current;
            if (distinctScreens > 0) {
              sw.peakSimul = Math.max(sw.peakSimul, distinctScreens);
              if (distinctScreens >= 2) sw.peakFrames++;
              const h = scanHeadingRef.current;
              if (h !== null) sw.sightings.push(h);
              // Capture the best-scoring screen for evidence
              const screenClasses = ['laptop', 'tv', 'monitor'] as const;
              const topPred = screenClasses
                .flatMap(cls => secondaryPreds.filter(p => p.class === cls && p.score >= MULTI_FACE_MIN_SCORE))
                .reduce<DetectedObject | null>((a, b) => (b.score > (a?.score ?? 0) ? b : a), null);
              if (topPred && topPred.score > sw.bestScore && remoteVideoRef.current) {
                sw.bestScore = topPred.score;
                sw.bestFrame = captureVideoFrame(remoteVideoRef.current);
              }
            }

            // Layer 1: simultaneous-screen threat (distinct count > 1 in one frame).
            // Only persist if ≥2 frames show multiple screens simultaneously.
            if (distinctScreens >= 2) {
              // Report as "laptop" (most common); exact class doesn't matter — it's "multiple screens detected".
              addScanThreat('laptop', 'secondary', secondaryPreds, distinctScreens);
            }
          }
        };

        const intervalId = setInterval(async () => {
          const curState = stateRef.current;
          const sid      = sessionIdRef.current;
          const now      = Date.now();

          // The 360° scan is owned by the dedicated fast loop (scanDetectRef) so it
          // can sample densely; skip the 1 Hz body here to avoid double-counting and
          // contending for the detector.
          if (curState === 'scanning') return;

          const cameras: Array<['primary' | 'secondary', HTMLVideoElement | null, HTMLCanvasElement | null]> = [
            ['primary',   localVideoRef.current,  localCanvasRef.current],
            ['secondary', remoteVideoRef.current, remoteCanvasRef.current],
          ];

          // ── Step 1: Run detection on all ready cameras ─────────────────────
          const detections: Partial<Record<'primary' | 'secondary', DetectedObject[]>> = {};
          for (const [src, video, canvas] of cameras) {
            if (!video || video.readyState < 2 || video.videoWidth === 0) continue;
            try {
              const preds = (await model.detect(video)) as DetectedObject[];
              if (canvas) drawBoxes(canvas, video, preds);
              detections[src] = preds;
            } catch { /* single frame error */ }
          }

          // ── Debug overlay (v3.5.21): live head-pose of BOTH cameras for tuning ──
          // Only runs while the debug toggle is on. Samples face-api on each feed and
          // publishes yaw, eye-span ratio and the frontal/facing verdicts so the
          // thresholds (FRONTAL_EYE_RATIO etc.) can be set against real values.
          if (debugRef.current && faceApiRef.current) {
            const fa   = faceApiRef.current;
            const opts = new fa.TinyFaceDetectorOptions({ scoreThreshold: 0.4 });
            try {
              const [pr, sr] = await Promise.all([
                localVideoRef.current  ? fa.detectSingleFace(localVideoRef.current,  opts).withFaceLandmarks(true) : Promise.resolve(null),
                remoteVideoRef.current ? fa.detectSingleFace(remoteVideoRef.current, opts).withFaceLandmarks(true) : Promise.resolve(null),
              ]);
              const pPose = readFacePose(pr);
              const sPose = readFacePose(sr);
              const pYaw = pPose ? pPose.yaw : null;
              const sYaw = sPose ? sPose.yaw : null;
              const diff = (pYaw !== null && sYaw !== null) ? Math.abs(sYaw - pYaw) : null;
              // Live "facing the phone" verdict — same logic as Step 3.5.
              const facing = !!sPose && sPose.frontal && !(pPose && pPose.frontal) &&
                             (sPose.eyeRatio - (pPose ? pPose.eyeRatio : 0)) > FRONTAL_RATIO_MARGIN;
              setDebugVals({
                pYaw, sYaw, diff, facing,
                pEyeR: pPose ? pPose.eyeRatio : null,
                sEyeR: sPose ? sPose.eyeRatio : null,
                pFrontal: pPose ? pPose.frontal : null,
                sFrontal: sPose ? sPose.frontal : null,
                pPitch: pPose ? pPose.pitch : null,
                pitchBase: pitchBaselineRef.current,
              });
            } catch { /* ignore single-frame error */ }
          }

          // (360° scan detection now lives in runScanDetection, driven by the
          //  dedicated fast loop below — the 1 Hz loop returns early when scanning.)

          // ── Step 3: FACE CHECK phase — BOTH cameras must confirm 1 face ────
          // Also runs during exam to keep the angle-check verdict current.
          if (curState === 'front_cam' || curState === 'ready' || curState === 'exam') {
            const primaryFaces   = countInPreds(detections['primary']   ?? [], 'person', 0.55);
            const secondaryFaces = countInPreds(detections['secondary'] ?? [], 'person', 0.55);
            setFaceCount(secondaryFaces);

            const bothOneFace = primaryFaces === 1 && secondaryFaces === 1;

            // ── Head-pose read of BOTH cameras (v3.5.21) ──────────────────────
            // Runs every ~ANGLE_SAMPLE_INTERVAL_MS REGARDLESS of bothOneFace, so the
            // facing-phone check (Step 3.5) still has a fresh pose when the LAPTOP has
            // lost the face — which is exactly what happens when the candidate turns
            // to look at the phone. (Previously this was gated behind bothOneFace, so
            // facing-the-phone could never be detected: the very act of turning to the
            // phone dropped the laptop face and froze the cache.) Frontal-ness is keyed
            // on eyeRatio, not the raw yaw, which collapses to ≈0 on a profile.
            let poseSampled = false;
            let poseError   = false;
            if (faceApiRef.current && localVideoRef.current && remoteVideoRef.current &&
                now - lastAngleCheckRef.current > ANGLE_SAMPLE_INTERVAL_MS) {
              lastAngleCheckRef.current = now;
              const fa   = faceApiRef.current;
              const opts = new fa.TinyFaceDetectorOptions({ scoreThreshold: 0.4 });
              try {
                const [priRes, secRes] = await Promise.all([
                  fa.detectSingleFace(localVideoRef.current,  opts).withFaceLandmarks(true),
                  fa.detectSingleFace(remoteVideoRef.current, opts).withFaceLandmarks(true),
                ]);
                lastPPoseRef.current   = readFacePose(priRes);
                lastSPoseRef.current   = readFacePose(secRes);
                lastYawTimeRef.current = now;
                poseSampled = true;

                // Calibrate the forward-pitch baseline (v3.5.24): while the candidate
                // is in the pre-exam face-check and clearly looking straight at the
                // laptop (frontal + near-zero yaw), EMA their natural nose-below-eyes
                // ratio. The exam up/down check measures deviation from THIS, so it
                // adapts per person/camera instead of a one-size threshold.
                const pp = lastPPoseRef.current;
                if (pp && (curState === 'front_cam' || curState === 'ready') &&
                    pp.frontal && Math.abs(pp.yaw) < 0.12) {
                  pitchBaselineRef.current = pitchBaselineRef.current === null
                    ? pp.pitch
                    : pitchBaselineRef.current * 0.8 + pp.pitch * 0.2;
                }
              } catch {
                poseError = true;
              }
            }

            if (bothOneFace) {
              // Clamp at the requirement so the UI never shows a runaway "31/3" while
              // the angle check is still settling — the gate only needs >= FACE_STREAK_REQ.
              faceStreakRef.current = Math.min(faceStreakRef.current + 1, FACE_STREAK_REQ);
              setFaceStreak(faceStreakRef.current);
              setExamEnabled(true);
              if (angleConfirmStartRef.current === 0) angleConfirmStartRef.current = now;

              // ── Camera-angle separation sample (v3.5.11 / v3.5.21) ──────────
              // "Different angle" when the two yaws differ enough OR exactly one
              // camera is frontal while the other is a profile — a frontal view and a
              // profile view ARE two different angles by definition. That second test
              // is what the old |Δyaw| missed: a profile's yaw collapses to ≈0, so a
              // frontal laptop + a profile phone looked like the SAME angle (the bug
              // behind "Phone may be at the same angle" firing on a clearly-separated
              // setup).
              if (poseSampled) {
                const pPose = lastPPoseRef.current;
                const sPose = lastSPoseRef.current;
                let sample: boolean | null = null;
                if (pPose && sPose) {
                  // Different angles ⇔ the two cameras see DIFFERENT amounts of face.
                  // eyeRatio is large head-on, small in profile, and (unlike yaw) does
                  // not collapse — so a frontal laptop + profile phone yields a large
                  // gap → "different" (pass), while two co-located cameras see the same
                  // pose → matching eyeRatios → small gap → "same angle" (warn). This
                  // replaces the old |Δyaw| test that read the correct setup as "same".
                  sample = Math.abs(pPose.eyeRatio - sPose.eyeRatio) > ANGLE_EYERATIO_GAP;
                } else if (pPose && !sPose) {
                  sample = true; // phone face unreadable while present → steep profile → different
                }

                if (sample !== null) {
                  const buf = angleSamplesRef.current;
                  // Fast recovery: if verdict was "same angle" and we now see a
                  // "different" sample, the user has repositioned the phone. Clear
                  // the stale buffer immediately so the new position is re-evaluated
                  // from scratch — without this, old "false" votes can delay the
                  // green light by up to ANGLE_SAMPLE_WINDOW × ANGLE_SAMPLE_INTERVAL_MS.
                  // Also snap angleOk → null so the blocking warning disappears at once
                  // rather than persisting through the re-check window.
                  if (sample === true && angleOkRef.current === false) {
                    buf.length = 0;
                    angleOkRef.current = null;
                    setAngleOk(null);
                    angleConfirmStartRef.current = now; // restart timeout clock
                  }
                  buf.push(sample);
                  if (buf.length > ANGLE_SAMPLE_WINDOW) buf.shift();

                  if (buf.length >= ANGLE_MIN_SAMPLES) {
                    const diffCount = buf.filter(Boolean).length;
                    const verdict   = diffCount * 2 >= buf.length; // majority "different" → pass
                    angleOkRef.current = verdict;
                    setAngleOk(verdict);
                  }
                }
              } else if (poseError && angleOkRef.current === null) {
                // Detector error — don't block on it.
                angleOkRef.current = true; setAngleOk(true);
              }

              // Timeout fallback: if faces are confirmed but the angle couldn't be
              // judged within the window (e.g. face-api can't land-mark either camera),
              // stop blocking so the candidate is never stuck. Only applies during the
              // initial face-check phases — not during the exam where a null verdict
              // means a fresh re-check is underway (not a stuck state).
              if (angleOkRef.current === null &&
                  curState !== 'exam' &&
                  now - angleConfirmStartRef.current > ANGLE_CONFIRM_TIMEOUT_MS) {
                angleOkRef.current = true;
                setAngleOk(true);
              }

              // Transition to ready once identity is confirmed AND the cameras are at
              // genuinely different angles (verdict === true). null = not yet judged →
              // hold in front_cam (the timeout above guarantees we don't hang).
              if (faceStreakRef.current >= FACE_STREAK_REQ &&
                  angleOkRef.current === true &&
                  curState === 'front_cam') {
                setState('ready');
              }

              // Reverse transition: if the angle later degrades to "same angle"
              // while sitting on the ready page (e.g. the phone is moved back in
              // line with the laptop), drop back to face-check so the blocking
              // warning re-appears and the "Proceed" button is withdrawn. Without
              // this, angleOk flips to false internally but the ready UI keeps
              // showing "All checks passed". (null = recovery in progress → keep
              // ready; only a confirmed false verdict demotes.)
              if (curState === 'ready' && angleOkRef.current === false) {
                setState('front_cam');
              }
            } else {
              // During exam, face loss is handled by flag emissions (Step 4) — don't
              // reset the streak counters or drop state back to face-check.
              if (curState !== 'exam') {
                faceStreakRef.current = 0;
                setFaceStreak(0);
                setExamEnabled(false);
                angleSamplesRef.current = [];
                angleConfirmStartRef.current = 0;
                // Reset verdict to null so the blocking warning doesn't linger while
                // the candidate is repositioning — a fresh check runs when faces return.
                angleOkRef.current = null;
                setAngleOk(null);
              }
              // If Take Exam was enabled and face is now lost, go back to face-check
              if (curState === 'ready') setState('front_cam');
            }
          }

          // ── Step 3.5: SECONDARY-device guidance (v3.5.12) ──────────────────
          // Drive the phone's on-screen guidance from what ITS OWN camera sees,
          // computed here (the primary runs the AI on the phone's WebRTC feed):
          //   • no person in the phone view            → 'no_face'      → "face not detected"
          //   • candidate looking AT the phone for >2s → 'facing_phone' → "look at the laptop"
          // Sent via SESSION_FACE_ALERT.hint, only when the hint changes. This replaces
          // the old min(primary,secondary) face alert, which wrongly told the candidate
          // to "look at the camera" whenever the *primary* lost the face.
          if ((curState === 'front_cam' || curState === 'ready' || curState === 'exam') && sid) {
            const secCount = countInPreds(detections['secondary'] ?? [], 'person', 0.55);
            let hint: 'no_face' | 'facing_phone' | 'ok';

            if (secCount === 0) {
              hint = 'no_face';
              secFacingSinceRef.current = 0;
            } else {
              // Is the candidate looking AT the phone? Reuse the pose snapshot Step 3
              // captured (throttled at ANGLE_SAMPLE_INTERVAL_MS — no extra inference).
              //
              // "Facing the phone" = the PHONE sees a clearly frontal face while the
              // LAPTOP does NOT — either the laptop sees a profile, or it has lost the
              // face entirely because the candidate turned away from it. Crucially this
              // no longer requires the laptop to have a readable face: that requirement
              // was self-defeating, because turning to the phone is precisely what makes
              // the laptop lose the face. Frontal-ness uses eyeRatio (robust), and we
              // require the phone to be clearly MORE frontal than the laptop so a shared
              // angle (phone beside laptop, both frontal) never trips it.
              // Cache expires after 2 s of no pose read.
              if (lastYawTimeRef.current !== 0 && now - lastYawTimeRef.current < 2000) {
                const pPose = lastPPoseRef.current; // laptop
                const sPose = lastSPoseRef.current; // phone
                const phoneEyeR  = sPose ? sPose.eyeRatio : 0;
                const laptopEyeR = pPose ? pPose.eyeRatio : 0;
                const facingNow =
                  !!sPose && sPose.frontal &&            // phone sees a frontal face
                  !(pPose && pPose.frontal) &&           // laptop does NOT (profile or no face)
                  (phoneEyeR - laptopEyeR) > FRONTAL_RATIO_MARGIN; // phone clearly more frontal
                if (facingNow) {
                  if (secFacingSinceRef.current === 0) secFacingSinceRef.current = now;
                } else {
                  secFacingSinceRef.current = 0; // looking at laptop / away = good
                }
              } else {
                secFacingSinceRef.current = 0; // stale — no recent pose, can't conclude
              }
              // Verdict from the sustained timer (persists between throttled samples).
              hint = (secFacingSinceRef.current !== 0 &&
                      now - secFacingSinceRef.current >= FACING_PHONE_MS)
                ? 'facing_phone' : 'ok';
            }

            // Expose facing-phone so the exam monitor can suppress a "no_face" flag on
            // the laptop while the candidate is (knowingly) turned toward the phone —
            // it's guidance, not a violation, so it must not count toward termination.
            facingPhoneRef.current = (hint === 'facing_phone');

            const angleWarnNow = angleOkRef.current === false;
            if (hint !== lastSecHintRef.current || angleWarnNow !== lastSecAngleWarnRef.current) {
              lastSecHintRef.current      = hint;
              lastSecAngleWarnRef.current = angleWarnNow;
              socketRef.current?.emit(SocketEvents.SESSION_FACE_ALERT, {
                sessionId: sid, faceCount: secCount, hint, angleWarn: angleWarnNow,
              } as FaceAlertPayload);
            }
          }

          // ── Step 4: EXAM monitoring — all 4 flags on BOTH cameras ──────────
          // Only counts after Take Exam is clicked (curState === 'exam')
          if (curState === 'exam' && sid) {
            for (const src of ['primary', 'secondary'] as const) {
              const preds = detections[src];
              if (!preds) continue;

              // Body presence (COCO person). This is the SECONDARY camera's whole job
              // (watch the room/presence); on the PRIMARY it also stands in for "is the
              // candidate even there". Kept at 0.55 for presence — a present person
              // clears it easily; the sustain streak below absorbs single-frame dips.
              const personCount = countInPreds(preds, 'person', 0.55);
              const phones  = countInPreds(preds, 'cell phone');
              // For laptops: flag if 2+ detected (1 = primary PC in background, normal)
              const devices = countInPreds(preds, 'laptop')
                            + countInPreds(preds, 'tv')
                            + countInPreds(preds, 'monitor');
              const examVid  = src === 'primary' ? localVideoRef.current : remoteVideoRef.current;

              // ── No-Face / person-absent (SUSTAINED) ──────────────────────────
              // Only a person GONE for NO_FACE_SUSTAIN_TICKS in a row counts — this
              // kills the old false climb where one COCO confidence dip (on a lossy
              // phone stream) fired "no face" while the candidate was plainly visible
              // (the team saw No-Face climb with a green face box on screen). The
              // PRIMARY is additionally suppressed while the candidate is knowingly
              // turned toward the phone (legitimate, covered by separate guidance).
              const noFaceRaw = personCount === 0 && !(src === 'primary' && facingPhoneRef.current);
              const nfStreak  = noFaceRaw ? (noFaceStreakRef.current[src] ?? 0) + 1 : 0;
              noFaceStreakRef.current[src] = nfStreak;
              checkFlag('no_face', src, nfStreak >= NO_FACE_SUSTAIN_TICKS, now, examVid, preds);

              // ── Multiple people (DE-DUPLICATED + SUSTAINED) ──────────────────
              // Count DISTINCT people (overlapping/contained COCO boxes for one body
              // are merged) and require a genuine 2nd person to persist several frames
              // before it counts. Fixes the proven false positive where a raised arm
              // or reflection on a single candidate read as "Multiple People".
              const distinct = distinctPersonCount(preds, MULTI_FACE_MIN_SCORE);
              const mfStreak = distinct > 1 ? (multiFaceStreakRef.current[src] ?? 0) + 1 : 0;
              multiFaceStreakRef.current[src] = mfStreak;
              checkFlag('multi_face', src, mfStreak >= MULTI_FACE_SUSTAIN_TICKS, now, examVid, preds);

              checkFlag('mobile_detected', src, phones > 0,  now, examVid, preds);
              checkFlag('laptop_detected', src, devices > 1, now, examVid, preds);
            }

            // ── Looking-away detection on PRIMARY camera — ADVISORY ONLY ─────
            // Left/right from yaw, up/down from pitch (vs the calibrated baseline).
            // Runs every 2 s on its own face-api inference (so it doesn't block the
            // 1 Hz COCO-SSD). v3.5.25: this is a *posture nudge only* — it shows the
            // real-time banner but DOES NOT count toward termination (the head-pose
            // estimate from the tiny landmark model is too noisy to end an exam on,
            // and the team saw it fire while frontal). It is also suppressed while the
            // candidate is turned toward the phone (legitimate — same suppression the
            // no_face flag uses), so "looking at the paired phone" never reads as a
            // posture problem.
            if (faceApiRef.current && localVideoRef.current &&
                now - (lastFlagRef.current['gaze_check'] ?? 0) > 2000) {
              lastFlagRef.current['gaze_check'] = now;
              const fa   = faceApiRef.current;
              const opts = new fa.TinyFaceDetectorOptions({ scoreThreshold: 0.5 });
              try {
                const result = await fa
                  .detectSingleFace(localVideoRef.current, opts)
                  .withFaceLandmarks(true);
                const pose = readFacePose(result);

                // Which way is the head turned? Pick the strongest threshold breach.
                let dir: LookAwayDirection | null = null;
                if (pose) {
                  const base    = pitchBaselineRef.current ?? PITCH_BASELINE_DEFAULT;
                  const yawMag  = Math.abs(pose.yaw) - LOOKING_AWAY_YAW_THRESHOLD;     // >0 ⇒ left/right
                  const downMag = (base - LOOKING_AWAY_PITCH_DOWN_DELTA) - pose.pitch; // >0 ⇒ down
                  const upMag   = pose.pitch - (base + LOOKING_AWAY_PITCH_UP_DELTA);   // >0 ⇒ up
                  const best    = Math.max(yawMag, downMag, upMag);
                  if (best > 0) {
                    if (best === yawMag)       dir = pose.yaw > 0 ? 'right' : 'left';
                    else if (best === downMag) dir = 'down';
                    else                       dir = 'up';
                  }
                }

                // Turning toward the paired phone is legitimate, not a posture
                // problem — drop the direction so the banner clears.
                if (facingPhoneRef.current) dir = null;

                if (dir) {
                  lookingAwayStreakRef.current++;
                  const sustained = lookingAwayStreakRef.current >= LOOKING_AWAY_STREAK;
                  if (sustained) {
                    // Banner only (advisory) — emit when newly active OR direction changed.
                    if (!lookingAwayActiveRef.current || lookingAwayDirRef.current !== dir) {
                      lookingAwayActiveRef.current = true;
                      lookingAwayDirRef.current = dir;
                      setLookingAway(true);
                      setLookingAwayDir(dir);
                      socketRef.current?.emit(SocketEvents.SESSION_LOOKING_AWAY, {
                        sessionId: sid, active: true, direction: dir,
                      } as LookingAwayPayload);
                    }
                    // NOTE: deliberately NO checkFlag here — looking-away never counts
                    // toward termination (advisory posture nudge only). See v3.5.25.
                  }
                } else {
                  lookingAwayStreakRef.current = 0;
                  if (lookingAwayActiveRef.current) {
                    lookingAwayActiveRef.current = false;
                    lookingAwayDirRef.current = null;
                    setLookingAway(false);
                    setLookingAwayDir(null);
                    socketRef.current?.emit(SocketEvents.SESSION_LOOKING_AWAY, {
                      sessionId: sid, active: false,
                    } as LookingAwayPayload);
                  }
                }
              } catch { /* ignore single-frame error */ }
            }
          }
        }, 1000);   // 1 s — exam/face-check cadence (scanning is handled below)

        detectionRef.current = intervalId;

        // Dedicated fast loop for the 360° scan — only fires while scanning, with a
        // busy guard so a slow inference can't pile up overlapping detections.
        const scanIntervalId = setInterval(async () => {
          if (stateRef.current !== 'scanning') return;
          if (scanBusyRef.current) return; // previous frame still running → self-throttle
          scanBusyRef.current = true;
          try { await runScanDetection(); }
          finally { scanBusyRef.current = false; }
        }, SCAN_DETECT_INTERVAL_MS);

        scanDetectRef.current = scanIntervalId;
      } catch (err) {
        console.error('[primary] TF.js init failed:', err);
      }
    })();

    return () => {
      cancelled = true;
      setAiReady(false);
      if (detectionRef.current) { clearInterval(detectionRef.current); detectionRef.current = null; }
      if (scanDetectRef.current) { clearInterval(scanDetectRef.current); scanDetectRef.current = null; }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [webrtcActiveState]);

  // ── Process scan detections after blob arrives ───────────────────────────────
  useEffect(() => {
    if (state !== 'processing') return;
    const timer = setTimeout(() => {
      const sid = sessionIdRef.current;
      if (!sid) return;
      const threats = scanDetectionsRef.current;

      // ── Multi-frame persistence filter (v3.5.7) ─────────────────────────────
      // Count how many separate detection cycles each label::source appeared in.
      // Only keep threats that persisted across ≥ SCAN_MIN_THREAT_FRAMES cycles —
      // this discards single-frame false positives (e.g. the candidate's face shown
      // on the laptop screen briefly registering as a "person") while still catching
      // a genuine object that stays in view as the camera pans.
      const frameCounts = new Map<string, number>();
      for (const t of threats) {
        const key = `${t.label}::${t.source}`;
        frameCounts.set(key, (frameCounts.get(key) ?? 0) + 1);
      }
      const persistentThreats = threats.filter(
        t => (frameCounts.get(`${t.label}::${t.source}`) ?? 0) >= SCAN_MIN_THREAT_FRAMES,
      );

      // Deduplicate by label+source. For each group report the PEAK per-frame count
      // (e.g. "2 laptops detected" = most laptops ever seen in one frame) and the
      // highest-confidence sample. (v3.5.8)
      const seen   = new Set<string>();
      const issues = persistentThreats
        .filter(t => {
          const key = `${t.label}::${t.source}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .map(t => {
          const group    = persistentThreats.filter(x => x.label === t.label && x.source === t.source);
          const best     = group.reduce((a, b) => (b.confidence > a.confidence ? b : a));
          const peakCount = group.reduce((m, x) => Math.max(m, x.count), 0);
          return { label: scanIssueLabel(t.label, t.source, peakCount), confidence: best.confidence, source: t.source };
        });

      // ── Screen position check: screens at multiple pan headings (v3.5.23) ─────
      // Layer 2 of screen detection. The per-frame path above only catches 2+
      // simultaneous screens. This catches 1 screen at heading A, then a DIFFERENT
      // screen at heading B later in the pan — each frame had count=1 so addScanThreat
      // never fired. We cluster sightings by heading: ≥2 clusters = ≥2 positions.
      // A single screen — even dwelled on or with flickering detection — keeps the
      // same heading, so it forms ONE cluster and is NOT flagged (the bug fix).
      const sw = scanScreenWindowRef.current;
      const screenAlreadyFlagged = issues.some(i =>
        i.source === 'secondary' && (
          i.label.includes('screen') || i.label.includes('laptop') ||
          i.label.includes('monitor') || i.label.includes('tv')
        ),
      );
      if (!screenAlreadyFlagged) {
        if (sw.peakFrames >= SCAN_MIN_THREAT_FRAMES) {
          // 2+ screens simultaneously, confirmed across ≥2 frames (more robust than Layer 1)
          issues.push({ label: scanIssueLabel('laptop', 'secondary', sw.peakSimul), confidence: sw.bestScore, source: 'secondary' });
          if (sw.bestFrame) persistentThreats.push({ label: 'laptop', confidence: sw.bestScore, source: 'secondary', frame: sw.bestFrame, count: sw.peakSimul });
        } else if (scanHeadingSeenRef.current) {
          // Cross-position check only runs when the phone actually streamed heading
          // data — otherwise we can't tell positions apart, so we skip rather than
          // risk a false "multiple screens" (graceful fallback to Layer 1 only).
          const clusters    = clusterHeadingCounts(sw.sightings, HEADING_CLUSTER_DEG);
          const solidCount  = clusters.filter(c => c >= HEADING_MIN_CLUSTER_HITS).length;
          if (solidCount >= 2) {
            issues.push({ label: scanIssueLabel('screen_positions', 'secondary', solidCount), confidence: sw.bestScore * 0.85, source: 'secondary' });
            if (sw.bestFrame) persistentThreats.push({ label: 'laptop', confidence: sw.bestScore * 0.85, source: 'secondary', frame: sw.bestFrame, count: solidCount });
            console.log(`[scan] screen positions=${solidCount} clusters=[${clusters.join(',')}] sightings=${sw.sightings.length} — possible extra device`);
          } else {
            console.log(`[scan] single screen position — clusters=[${clusters.join(',')}] sightings=${sw.sightings.length} (no flag)`);
          }
        } else if (sw.sightings.length === 0 && sw.peakSimul > 0) {
          console.log('[scan] no heading data — skipped cross-position screen check (Layer 1 only)');
        }
      }

      // ── "No candidate visible" on the primary camera (v3.5.8) ───────────────
      // The candidate should stay seated facing the laptop webcam during the scan.
      // If the primary camera actually ran (≥3 frames) but saw a person in fewer than
      // SCAN_MIN_THREAT_FRAMES of them, flag it. Uses the lenient presence threshold so
      // a seated-but-weakly-detected candidate isn't falsely reported absent.
      if (scanPrimaryFramesRef.current >= 3 &&
          scanPrimaryPersonFramesRef.current < SCAN_MIN_THREAT_FRAMES) {
        const primaryFrame = captureVideoFrame(localVideoRef.current!);
        issues.unshift({ label: 'No candidate visible on primary camera', confidence: 1, source: 'primary' });
        if (primaryFrame) persistentThreats.push({ label: 'no_candidate', confidence: 1, source: 'primary', frame: primaryFrame, count: 1 });
        console.log(`[scan] no-candidate: primary saw a person in ${scanPrimaryPersonFramesRef.current}/${scanPrimaryFramesRef.current} frames`);
      }

      if (issues.length === 0) {
        if (threats.length > 0)
          console.log(`[scan] ${threats.length} transient detection(s) discarded — none persisted ≥${SCAN_MIN_THREAT_FRAMES} frames`);
        socketRef.current?.emit(SocketEvents.SESSION_SCAN_OK, { sessionId: sid } as ScanOkPayload);
        setState('front_cam');
        faceStreakRef.current = 0; setFaceStreak(0); setExamEnabled(false);
        // Fresh face-check → reset the camera-angle verdict + samples.
        angleSamplesRef.current = []; angleConfirmStartRef.current = 0;
        angleOkRef.current = null; setAngleOk(null);
        lastSecHintRef.current = 'ok'; secFacingSinceRef.current = 0;
      } else {
        const frames = persistentThreats.map(t => t.frame).filter((f): f is string => f !== null).slice(0, 4);
        const payload: ScanIssuesPayload = { sessionId: sid, issues, frames };
        socketRef.current?.emit(SocketEvents.SESSION_SCAN_ISSUES, payload);
        setScanIssues(payload);
        setState('scan_issues');
      }
    }, 3000);
    return () => clearTimeout(timer);
  }, [state]);

  // ── Session actions ──────────────────────────────────────────────────────────
  const startSession = useCallback(async () => {
    setState('loading');
    try {
      const res = await fetch(`${API_BASE}/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ webOrigin: window.location.origin + window.location.pathname.replace(/\/$/, '') }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as { sessionId: string; primaryToken: string; secondaryUrl: string; qrDataUrl: string };
      primaryTokenRef.current = data.primaryToken;
      setSessionId(data.sessionId);
      setQrDataUrl(data.qrDataUrl);
      setSecondaryUrl(data.secondaryUrl);
      socketRef.current!.emit(SocketEvents.SESSION_JOIN, { token: data.primaryToken } as SessionJoinPayload);
      setState('waiting');
    } catch (err) {
      console.error('startSession failed:', err);
      setState('error');
    }
  }, []);

  // Reset all per-scan accumulators (detections, presence counters, screen
  // sightings, and the streamed pan-heading state) before a fresh 360° scan.
  const resetScanAccumulators = useCallback(() => {
    scanDetectionsRef.current = [];
    scanPrimaryFramesRef.current = 0;
    scanPrimaryPersonFramesRef.current = 0;
    scanScreenWindowRef.current = newScreenWindow();
    scanHeadingRef.current = null;
    scanHeadingSeenRef.current = false;
  }, []);

  const requestScan = useCallback(() => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    resetScanAccumulators();
    socketRef.current?.emit(SocketEvents.SESSION_SCAN_REQUEST, { sessionId: sid } as ScanRequestPayload);
    setState('scanning');
  }, [resetScanAccumulators]);

  const retryScan = useCallback(() => {
    resetScanAccumulators();
    setScanIssues(null);
    const sid = sessionIdRef.current;
    if (sid) socketRef.current?.emit(SocketEvents.SESSION_SCAN_REQUEST, { sessionId: sid } as ScanRequestPayload);
    setState('scanning');
  }, [resetScanAccumulators]);

  const submitRepair = useCallback(() => {
    const sid = sessionId;
    if (!sid || !socketRef.current) return;
    socketRef.current.emit(SocketEvents.SESSION_REPAIR, {
      sessionId: sid, reason: repairReason, notes: repairNotes || undefined,
    } as RepairPayload);
    setRepairNotes('');
    setScanIssues(null);
    scanDetectionsRef.current = []; scanScreenWindowRef.current = newScreenWindow();
    setState('waiting');
  }, [sessionId, repairReason, repairNotes]);

  const resetToIdle = useCallback(() => {
    cleanupWebRTC();
    setState('idle');
    setSessionId(null);
    setQrDataUrl(null);
    setSecondaryUrl(null);
    setFlagStatuses({});
    setFlagSnapshots({});
    setExpandedFlag(null);
    terminatingFlagRef.current = null;
    setFaceStreak(0);
    setExamEnabled(false);
    setActiveAlert(null);
    setAiReady(false);
    setAngleConfirmed(false);
    primaryTokenRef.current   = null;
    scanDetectionsRef.current = []; scanScreenWindowRef.current = newScreenWindow();
    faceStreakRef.current     = 0;
    lastFlagRef.current       = {};
    flagClearRef.current      = {};
    noFaceStreakRef.current    = {};
    multiFaceStreakRef.current = {};
    angleSamplesRef.current   = [];
    angleConfirmStartRef.current = 0;
    angleOkRef.current        = null;
    setAngleOk(null);
    lastSecHintRef.current      = 'ok';
    lastSecAngleWarnRef.current = false;
    secFacingSinceRef.current   = 0;
    facingPhoneRef.current      = false;
    lastPPoseRef.current      = null;
    lastSPoseRef.current      = null;
    lastYawTimeRef.current    = 0;
    lookingAwayStreakRef.current = 0;
    lookingAwayActiveRef.current = false;
    lookingAwayDirRef.current = null;
    pitchBaselineRef.current  = null;
    setLookingAway(false);
    setLookingAwayDir(null);
  }, [cleanupWebRTC]);

  // ── Render ───────────────────────────────────────────────────────────────────
  const showStepBar = !['idle','loading','error','frozen','terminated'].includes(state);

  return (
    <div className="app">
      <header className="app__header">
        <SifyLogo />
        <div className="app__header-right">
          <button
            type="button"
            className={`debug-toggle ${debug ? 'debug-toggle--on' : ''}`}
            onClick={() => setDebug(d => !d)}
            title="Toggle angle-debug overlay"
          >
            🐛 Debug {debug ? 'ON' : 'OFF'}
          </button>
          <span className="badge badge--muted">PRIMARY</span>
        </div>
      </header>

      {debug && (
        <div className="debug-panel">
          <div className="debug-panel__title">🐛 Debug</div>
          <select
            className="debug-panel__select"
            value={debugFlag}
            onChange={e => setDebugFlag(e.target.value as 'angle' | ExamFlagType)}
          >
            <option value="angle">📐 Camera Angle</option>
            {FLAG_TYPES.map(t => (
              <option key={t} value={t}>{FLAG_CONFIG[t].icon} {FLAG_CONFIG[t].label}</option>
            ))}
          </select>

          {debugFlag === 'angle' ? (
            <>
              <div className="debug-panel__row"><span>Primary yaw</span><b>{fmtYaw(debugVals.pYaw)}</b></div>
              <div className="debug-panel__row"><span>Secondary yaw</span><b>{fmtYaw(debugVals.sYaw)}</b></div>
              <div className="debug-panel__row"><span>|Δ yaw|</span><b>{fmtYaw(debugVals.diff)}</b></div>
              <hr className="debug-panel__hr" />
              <div className="debug-panel__row"><span>Primary eyeR</span>
                <b style={{ color: debugVals.pFrontal ? 'var(--ok)' : 'var(--muted)' }}>{fmtYaw(debugVals.pEyeR)}</b>
              </div>
              <div className="debug-panel__row"><span>Secondary eyeR</span>
                <b style={{ color: debugVals.sFrontal ? 'var(--ok)' : 'var(--muted)' }}>{fmtYaw(debugVals.sEyeR)}</b>
              </div>
              <div className="debug-panel__row"><span>frontal if eyeR &gt;</span><b>{FRONTAL_EYE_RATIO}</b></div>
              <hr className="debug-panel__hr" />
              <div className="debug-panel__row"><span>|Δ eyeR|</span>
                <b>{debugVals.pEyeR === null || debugVals.sEyeR === null
                    ? '—' : fmtYaw(Math.abs(debugVals.pEyeR - debugVals.sEyeR))}</b>
              </div>
              <div className="debug-panel__row"><span>pass if |Δ eyeR| &gt;</span><b>{ANGLE_EYERATIO_GAP}</b></div>
              <div className="debug-panel__row"><span>P frontal / S frontal</span>
                <b>{debugVals.pFrontal === null ? '—' : debugVals.pFrontal ? 'Y' : 'n'}
                  {' / '}
                  {debugVals.sFrontal === null ? '—' : debugVals.sFrontal ? 'Y' : 'n'}</b>
              </div>
              <div className="debug-panel__row"><span>facing phone?</span>
                <b style={{ color: debugVals.facing ? 'var(--err)' : 'var(--ok)' }}>
                  {debugVals.facing === null ? '—' : debugVals.facing ? 'YES' : 'no'}
                </b>
              </div>
              <div className="debug-panel__row"><span>angleOk</span><b>{angleOk === null ? '—' : String(angleOk)}</b></div>
              <hr className="debug-panel__hr" />
              <div className="debug-panel__row"><span>Primary pitch</span><b>{fmtYaw(debugVals.pPitch)}</b></div>
              <div className="debug-panel__row"><span>pitch baseline</span><b>{fmtYaw(debugVals.pitchBase)}</b></div>
              <div className="debug-panel__row"><span>down / up Δ</span><b>{LOOKING_AWAY_PITCH_DOWN_DELTA} / {LOOKING_AWAY_PITCH_UP_DELTA}</b></div>
              <div className="debug-panel__row"><span>looking away</span>
                <b style={{ color: lookingAway ? 'var(--err)' : 'var(--ok)' }}>
                  {lookingAway ? (lookingAwayDir ?? 'YES') : 'no'}
                </b>
              </div>
              <div className="debug-panel__hint">eyeR: high = frontal · low = profile · pitch: low = down, high = up</div>
            </>
          ) : (
            (() => {
              const ft = debugFlag as ExamFlagType;
              const status = flagStatuses[ft];
              const limit  = flagThresholds[ft];
              const cfg    = FLAG_CONFIG[ft];
              const remaining = status?.remaining ?? limit;
              return (
                <>
                  <div className="debug-panel__row"><span>Count</span><b>{status?.count ?? 0}</b></div>
                  <div className="debug-panel__row"><span>Limit</span><b>{limit}</b></div>
                  <div className="debug-panel__row"><span>Remaining</span>
                    <b style={{ color: remaining <= 1 ? 'var(--err)' : remaining <= 3 ? 'var(--warn)' : 'var(--ok)' }}>
                      {remaining}
                    </b>
                  </div>
                  <hr className="debug-panel__hr" />
                  <div className="debug-panel__row"><span>Debounce</span><b>{EXAM_FLAG_DEBOUNCE_MS / 1000}s</b></div>
                  <div className="debug-panel__hint">{cfg.icon} {cfg.label}</div>
                </>
              );
            })()
          )}
        </div>
      )}

      {showStepBar && <StepBar current={state} />}

      <main className="app__main">

        {/* ── idle ──────────────────────────────────────────────────────── */}
        {state === 'idle' && (
          <div className="home">
            <section className="card card--center card--hero">
              <div className="hero-icon">🎓</div>
              <h2 className="hero-title">Start Exam Session</h2>
              <p className="muted">A QR code will appear for your mobile device to scan and pair.</p>
              <button className="btn btn--primary btn--lg" onClick={startSession}>Start Session</button>
            </section>

            {/* How-to guide — shown only on the home screen */}
            <section className="card howto">
              <h3 className="howto__title">How to use 360° Proctoring</h3>

              <div className="howto__callout">
                <strong>📶 A strong, stable Wi-Fi connection is strongly recommended.</strong>
                Keep <b>both devices (laptop &amp; phone) on the same Wi-Fi network</b> — most connection drops and false alerts come from a weak or mismatched network.
              </div>

              <ol className="howto__steps">
                <li className="howto__step">
                  <span className="howto__num">1</span>
                  <span className="howto__step-body"><b>Start Session</b> — tap the button above; a QR code appears on this screen.</span>
                </li>
                <li className="howto__step">
                  <span className="howto__num">2</span>
                  <span className="howto__step-body"><b>Pair Mobile</b> — open the <b>360 Proctor app</b> on your phone and scan this QR from inside the app (install it first if prompted — see below).</span>
                </li>
                <li className="howto__step">
                  <span className="howto__num">3</span>
                  <span className="howto__step-body"><b>360° Scan</b> — in the app, slowly pan the phone around your room and desk so the surroundings are recorded.</span>
                </li>
                <li className="howto__step">
                  <span className="howto__num">4</span>
                  <span className="howto__step-body"><b>AI Check</b> — the app confirms no extra people, phones, or screens are present.</span>
                </li>
                <li className="howto__step">
                  <span className="howto__num">5</span>
                  <span className="howto__step-body"><b>Face Check</b> — face the laptop and place the phone <b>30–45° to your side</b>, so the two cameras see clearly different angles.</span>
                </li>
                <li className="howto__step">
                  <span className="howto__num">6</span>
                  <span className="howto__step-body"><b>Take Exam</b> — once every check passes, the button unlocks and monitoring begins.</span>
                </li>
              </ol>

              <p className="howto__note">
                📱 <b>360 Proctor app:</b> pairing, the room scan and the exam all run inside the app on your phone — not a browser tab. If it isn’t installed yet, you’ll be guided to add it; follow the on-screen steps, or use this quick guide.
                <span className="info-tip" tabIndex={0} role="button" aria-label="How to install the 360 Proctor app on your phone">
                  <span className="info-tip__icon" aria-hidden="true">i</span>
                  <span className="info-tip__pop" role="tooltip">
                    <b className="info-tip__head">Install the 360 Proctor app</b>
                    <span className="info-tip__os">📱 Android — Chrome</span>
                    <ol>
                      <li>Open the paired link in <b>Chrome</b>.</li>
                      <li>Tap the <b>⋮</b> menu (top-right).</li>
                      <li>Tap <b>Install app</b> / <b>Add to Home screen</b>.</li>
                      <li>Tap <b>Install</b> to confirm.</li>
                    </ol>
                    <span className="info-tip__os"> iPhone / iPad — Safari</span>
                    <ol>
                      <li>Open the paired link in <b>Safari</b>.</li>
                      <li>Tap the <b>Share</b> icon (the square with an up-arrow).</li>
                      <li>Choose <b>Add to Home Screen</b>.</li>
                      <li>Tap <b>Add</b> (top-right).</li>
                    </ol>
                  </span>
                </span>
              </p>

              <p className="howto__tips muted small">
                <b>During the exam:</b> stay seated and face the laptop, keep the phone in its position, ensure good lighting, and don’t switch tabs or leave your seat.
              </p>
            </section>
          </div>
        )}

        {state === 'error' && (
          <section className="card card--center">
            <p className="muted">Could not reach the server.</p>
            <button className="btn btn--primary" onClick={() => setState('idle')}>Try again</button>
          </section>
        )}

        {state === 'loading' && (
          <section className="card card--center"><p className="muted">Creating session…</p></section>
        )}

        {/* ── waiting ───────────────────────────────────────────────────── */}
        {state === 'waiting' && (
          <section className="card card--center">
            <h2 className="section-label">Scan with your mobile device</h2>
            {qrDataUrl && <img src={qrDataUrl} alt="Pairing QR" className="qr-code" />}
            <p className="muted small">
              Same PC?{' '}
              <a href={secondaryUrl ?? '#'} target="_blank" rel="noreferrer" className="link">Open secondary tab ↗</a>
            </p>
            <p className="muted small">Session: <code>{sessionId}</code></p>
            <span className="badge badge--connecting pulse">Waiting for mobile…</span>
          </section>
        )}

        {/* ══ PERSISTENT VIDEO GRID — never unmounted while WebRTC is active ══
             Keeping the <video> elements in the DOM at all times means srcObject
             is never lost when state changes (scan → face check → exam etc.)
        ═══════════════════════════════════════════════════════════════════════ */}
        {webrtcActiveState && (
          <div className="video-grid">
            <VideoTile label="Your camera" videoRef={localVideoRef} canvasRef={localCanvasRef} />
            <VideoTile
              label={
                state === 'scanning'
                  ? 'Room scan in progress'
                  : (state === 'front_cam' || state === 'ready')
                  ? 'Front camera — face detection'
                  : state === 'exam'
                  ? 'Mobile camera'
                  : `Room camera${!hasRemote ? ' (connecting…)' : ''}`
              }
              videoRef={remoteVideoRef}
              canvasRef={remoteCanvasRef}
            />
          </div>
        )}

        {/* ── paired ────────────────────────────────────────────────────── */}
        {state === 'paired' && (
          <>
            {(rtcState !== 'connected' || !hasRemote || !aiReady) ? (
              <section className="card card--center ai-loading">
                <div className="spinner" />
                <p className="hero-title" style={{ fontSize: 15, marginBottom: 4 }}>Setting up proctoring…</p>
                <div className="ai-loading__steps">
                  <div className={`ai-loading__step ${rtcState === 'connected' ? 'ai-loading__step--done' : 'ai-loading__step--wait'}`}>
                    {rtcState === 'connected' ? '✓' : '⏳'}&nbsp; Video connection
                  </div>
                  <div className={`ai-loading__step ${hasRemote ? 'ai-loading__step--done' : 'ai-loading__step--wait'}`}>
                    {hasRemote ? '✓' : '⏳'}&nbsp; Mobile video stream
                  </div>
                  <div className={`ai-loading__step ${aiReady ? 'ai-loading__step--done' : 'ai-loading__step--wait'}`}>
                    {aiReady ? '✓' : '⏳'}&nbsp; AI detection models
                  </div>
                </div>
                <p className="muted small">Please wait — usually takes 10–20 seconds.</p>
              </section>
            ) : (
              <section className="card card--center card--scan-cta">
                <div className="pulse-ring">📷</div>
                <h2 className="hero-title" style={{ fontSize: 16 }}>Ready — all systems online</h2>
                <p className="muted">Click below to send a 360° scan request to the mobile device.</p>
                <button className="btn btn--primary btn--lg" onClick={requestScan}>
                  Start 360° Room Scan
                </button>
              </section>
            )}
            <StatusBar rtcState={rtcState} sessionId={sessionId} />
          </>
        )}

        {/* ── scanning ──────────────────────────────────────────────────── */}
        {state === 'scanning' && (
          <>
            <section className="card card--center">
              <div className="scan-anim">🎥</div>
              <p className="muted">Secondary device is scanning the room…</p>
              <p className="muted small">AI watching for phones (secondary), extra laptops, multiple people.</p>
              <button
                className="btn btn--sm"
                style={{ marginTop: 14, opacity: 0.7 }}
                onClick={() => {
                  scanDetectionsRef.current = [];
                  showAlert('Scan cancelled — click "Start 360° Room Scan" to retry');
                  setState('paired');
                }}
              >
                Cancel Scan
              </button>
            </section>
            <StatusBar rtcState={rtcState} />
          </>
        )}

        {/* ── processing ────────────────────────────────────────────────── */}
        {state === 'processing' && (
          <section className="card card--center">
            <div className="spinner" />
            <p className="muted">Analysing room scan for potential violations…</p>
          </section>
        )}

        {/* ── scan_issues ───────────────────────────────────────────────── */}
        {state === 'scan_issues' && scanIssues && (
          <>
            <section className="card card--warn">
              <h2 className="section-label">⚠️ Issues detected in room scan</h2>
              <div className="issues-list">
                {scanIssues.issues.map((iss, i) => (
                  <div key={i} className="issue-row">
                    <span className="issue-row__label">{iss.label}</span>
                    <span className="issue-row__conf">{Math.round(iss.confidence * 100)}%</span>
                    <span className="issue-row__src">{iss.source}</span>
                  </div>
                ))}
              </div>
            </section>
            {scanIssues.frames.length > 0 && (
              <div className="scan-frame-grid">
                {scanIssues.frames.map((f, i) => (
                  <img key={i} src={f} alt={`Detection ${i + 1}`} className="scan-frame" />
                ))}
              </div>
            )}
            <section className="card card--center">
              <div className="scan-advice">
                {Array.from(new Set(scanIssues.issues.map(iss => scanIssueAdvice(iss.label)))).map((advice, i) => (
                  <p key={i} className="muted">• {advice}</p>
                ))}
              </div>
              <button className="btn btn--primary btn--lg" onClick={retryScan}>🔄 Retry 360° Scan</button>
            </section>
          </>
        )}

        {/* ── front_cam + ready ─────────────────────────────────────────── */}
        {(state === 'front_cam' || state === 'ready') && (
          <>
            {activeAlert && <div className="alert alert--danger">{activeAlert}</div>}
            <section className="card">
              <FaceMeter faceCount={faceCount} streak={faceStreak} required={FACE_STREAK_REQ} />
              <p className="muted small" style={{ marginTop: 8, textAlign: 'center' }}>
                Both cameras must detect exactly one face to enable the exam.
              </p>
            </section>

            {/* Camera angle warning — blocking on face-check page */}
            {state === 'front_cam' && angleOk === false && (
              <section className="card angle-warning">
                <span className="angle-warning__icon">📐</span>
                <div>
                  <p><strong>Phone camera is at the same angle as the laptop camera.</strong></p>
                  <p className="muted small">Place the phone to one side — about a 30–45° angle from the laptop — so the two cameras see you from different directions.</p>
                  <p className="muted small">Checking again automatically…</p>
                </div>
              </section>
            )}

            <section className="card card--center card--exam-gate">
              {state === 'ready' && examEnabled ? (
                angleConfirmed ? (
                  <>
                    <p className="ok-text">✅ Identity confirmed — exam is ready</p>
                    <button className="btn btn--primary btn--lg btn--exam" onClick={() => setState('exam')}>
                      Take Exam
                    </button>
                  </>
                ) : (
                  <>
                    <p className="ok-text">✅ All checks passed</p>
                    <p className="muted small" style={{ maxWidth: 300, textAlign: 'center' }}>
                      Camera angle verified — phone is correctly positioned.<br />
                      Keep it steady at this angle throughout the exam.
                    </p>
                    <button className="btn btn--primary btn--lg" onClick={() => setAngleConfirmed(true)}>
                      OK — Proceed to Exam
                    </button>
                  </>
                )
              ) : (
                <>
                  <p className="muted">
                    {faceCount === 0
                      ? '⚠️ No face detected — position yourself in front of both cameras'
                      : faceCount > 1
                      ? '⚠️ Multiple people detected — only the candidate is allowed'
                      : `Confirming identity on both cameras… ${faceStreak}/${FACE_STREAK_REQ}`}
                  </p>
                  {state === 'ready' && (
                    <button className="btn btn--primary btn--lg btn--exam" disabled>
                      Take Exam (face check…)
                    </button>
                  )}
                </>
              )}
            </section>
          </>
        )}

        {/* ── Violation limits panel — fixed bottom-right, editable in face-check ── */}
        {(state === 'front_cam' || state === 'ready') && (
          <div className="flag-limits-panel">
            <div className="flag-limits-panel__title">⚠️ Violation Limits</div>
            <div className="flag-limits__list">
              {FLAG_TYPES.map(t => (
                <div className="flag-limit-row" key={t}>
                  <span className="flag-limit-row__icon">{FLAG_CONFIG[t].icon}</span>
                  <span className="flag-limit-row__label">{FLAG_CONFIG[t].label}</span>
                  <input
                    type="number"
                    min={1}
                    max={99}
                    className="flag-limit-row__input"
                    value={flagThresholds[t]}
                    onChange={e => {
                      const v = Math.max(1, Math.min(99, Math.round(Number(e.target.value) || 1)));
                      setFlagThresholds(prev => ({ ...prev, [t]: v }));
                    }}
                  />
                </div>
              ))}
            </div>
            <p className="flag-limits-panel__hint">Max warnings before session ends</p>
          </div>
        )}

        {/* ── exam ──────────────────────────────────────────────────────── */}
        {state === 'exam' && (
          <>
            {activeAlert && <div className="alert alert--danger">{activeAlert}</div>}
            {angleOk === false && (
              <div className="alert alert--warn" role="alert">
                ⚠️ Phone camera may now be at the same angle as the laptop — consider repositioning.
              </div>
            )}
            {lookingAway && (
              <div className="looking-away-banner" role="alert">
                👀 Candidate is {lookAwayLabel(lookingAwayDir)} — <strong>face the laptop</strong>
              </div>
            )}
            <section className="card card--exam-active">
              <h2 className="section-label">Exam in progress</h2>
              <p className="muted small">Both cameras monitored — no face, multiple people, phone, or extra device will be flagged.</p>
              {Object.keys(flagStatuses).length > 0 && (
                <div className="flag-counters">
                  {(Object.entries(flagStatuses) as [ExamFlagType, FlagStatus][]).map(([type, status]) => {
                    const snaps = flagSnapshots[type] ?? [];
                    const isOpen = expandedFlag === type;
                    return (
                      <div key={type} className="flag-counter-wrap">
                        <div
                          className={`flag-counter ${status.remaining <= 1 ? 'flag-counter--critical' : status.remaining <= 3 ? 'flag-counter--warn' : ''}${snaps.length > 0 ? ' flag-counter--clickable' : ''}`}
                          onClick={() => snaps.length > 0 && setExpandedFlag(isOpen ? null : type)}
                          title={snaps.length > 0 ? 'Click to view snapshots' : undefined}
                        >
                          <span className="flag-counter__icon">{FLAG_CONFIG[type].icon}</span>
                          <span className="flag-counter__label">{FLAG_CONFIG[type].label}</span>
                          <span className="flag-counter__count">{status.count}/{status.threshold}</span>
                          {snaps.length > 0 && (
                            <span className="flag-counter__chevron">{isOpen ? '▲' : '▼'}</span>
                          )}
                          <div className="flag-counter__bar-wrap">
                            <div
                              className="flag-counter__bar"
                              style={{ width: `${Math.min((status.count / status.threshold) * 100, 100)}%` }}
                            />
                          </div>
                        </div>
                        {isOpen && snaps.length > 0 && (
                          <div className="flag-snaps">
                            {snaps.map((snap, i) => (
                              <div key={i} className="flag-snap">
                                <img src={snap.frame} alt={`${FLAG_CONFIG[type].label} #${i + 1}`} className="flag-snap__img" />
                                <span className="flag-snap__badge flag-snap__badge--ts">
                                  {new Date(snap.ts).toLocaleTimeString()}
                                </span>
                                <span className="flag-snap__badge flag-snap__badge--src">
                                  {snap.source === 'primary' ? '💻' : '📱'}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}

        {/* ── frozen (mobile disconnected) ──────────────────────────────── */}
        {state === 'frozen' && (
          <div className="freeze-overlay">
            <div className="freeze-box">
              <h2>📵 Exam Frozen</h2>
              <p>Mobile device disconnected. Select a reason and re-pair.</p>
              <div className="form-group">
                <label>Reason</label>
                <select className="select" value={repairReason} onChange={e => setRepairReason(e.target.value as UnpairReason)}>
                  {UNPAIR_REASONS.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
                </select>
              </div>
              <div className="form-group">
                <label>Notes (optional)</label>
                <input className="input" type="text" value={repairNotes}
                  onChange={e => setRepairNotes(e.target.value)} placeholder="Optional details…" />
              </div>
              <button className="btn btn--primary" onClick={submitRepair}>Re-pair Mobile Device</button>
            </div>
          </div>
        )}

        {/* ── terminated (flag limit reached) ───────────────────────────── */}
        {state === 'terminated' && (() => {
          const termFlag = terminatingFlagRef.current;
          const termSnaps = termFlag ? (flagSnapshots[termFlag] ?? []) : [];
          return (
            <div className="freeze-overlay">
              <div className="freeze-box freeze-box--terminated">
                <div style={{ fontSize: 52, marginBottom: 12 }}>🚫</div>
                <h2>Session Terminated</h2>
                <p>Your exam session has been terminated due to repeated violations.</p>
                <p className="muted small">Please contact your examiner to reschedule.</p>

                {termFlag && termSnaps.length > 0 && (
                  <div className="term-timeline">
                    <div className="term-timeline__title">
                      {FLAG_CONFIG[termFlag].icon} {FLAG_CONFIG[termFlag].label} — Violation Evidence
                    </div>
                    <div className="term-timeline__snaps">
                      {termSnaps.map((snap, i) => (
                        <div key={i} className="term-snap">
                          <img src={snap.frame} alt={`Violation ${i + 1}`} className="term-snap__img" />
                          <span className="term-snap__badge term-snap__badge--num">#{i + 1}</span>
                          <span className="term-snap__badge term-snap__badge--ts">
                            {new Date(snap.ts).toLocaleTimeString()}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {Object.keys(flagStatuses).length > 0 && (
                  <div className="flag-counters flag-counters--summary">
                    {(Object.entries(flagStatuses) as [ExamFlagType, FlagStatus][]).map(([type, status]) => (
                      <div key={type} className={`flag-counter ${status.remaining === 0 ? 'flag-counter--critical' : ''}`}>
                        <span className="flag-counter__icon">{FLAG_CONFIG[type].icon}</span>
                        <span className="flag-counter__label">{FLAG_CONFIG[type].label}</span>
                        <span className="flag-counter__count">{status.count}/{status.threshold}</span>
                      </div>
                    ))}
                  </div>
                )}
                <button className="btn btn--primary" style={{ marginTop: 16 }} onClick={resetToIdle}>
                  Back to Start
                </button>
              </div>
            </div>
          );
        })()}

      </main>
    </div>
  );
}

// ── Shared sub-components ──────────────────────────────────────────────────────
function VideoTile({
  label, videoRef, canvasRef,
}: { label: string; videoRef: React.RefObject<HTMLVideoElement>; canvasRef: React.RefObject<HTMLCanvasElement> }) {
  return (
    <div className="video-tile">
      <p className="video-tile__label">{label}</p>
      <div className="video-tile__wrap">
        <video ref={videoRef} autoPlay playsInline muted className="video-tile__video" />
        <canvas ref={canvasRef} className="video-tile__canvas" />
      </div>
    </div>
  );
}

function StatusBar({ rtcState, sessionId }: { rtcState: RtcState; sessionId?: string | null }) {
  return (
    <section className="card status-grid">
      <div className="status-item">
        <span className="status-item__label">WebRTC</span>
        <span className={`badge ${rtcState === 'connected' ? 'badge--connected' : rtcState === 'failed' ? 'badge--err' : 'badge--connecting'}`}>
          {rtcState}
        </span>
      </div>
      {sessionId && (
        <div className="status-item" style={{ gridColumn: '1 / -1' }}>
          <span className="status-item__label">Session ID</span>
          <code style={{ fontSize: 11, wordBreak: 'break-all' }}>{sessionId}</code>
        </div>
      )}
    </section>
  );
}

function FaceMeter({ faceCount, streak, required }: { faceCount: number; streak: number; required: number }) {
  return (
    <div className="face-meter">
      <div className="face-meter__row">
        <span className="face-meter__label">Face detection</span>
        <span className={`badge ${faceCount === 1 ? 'badge--connected' : faceCount === 0 ? 'badge--err' : 'badge--connecting'}`}>
          {faceCount === 0 ? 'No face' : faceCount === 1 ? '✓ 1 person' : `${faceCount} people`}
        </span>
      </div>
      <div className="face-meter__bar-wrap">
        <div className="face-meter__bar" style={{ width: `${Math.min(streak / required, 1) * 100}%` }} />
      </div>
      <p className="face-meter__hint muted small">
        {faceCount === 1
          ? streak >= required ? 'Identity confirmed' : `Confirming… ${streak}/${required}`
          : faceCount > 1 ? '⚠️ Multiple people — only candidate allowed'
          : 'Point mobile camera at your face and sit in front of laptop camera'}
      </p>
    </div>
  );
}

// ─── Secondary view ────────────────────────────────────────────────────────────
type PairingState  = 'connecting' | 'pairing' | 'active' | 'error';
type CamState      = 'idle' | 'requesting' | 'active' | 'denied' | 'no_https' | 'error';
type SecScanState  = 'waiting' | 'scanning' | 'uploading' | 'issues' | 'front_cam' | 'monitoring';

// Shown inside the PWA when the app is opened in a plain browser (not standalone).
// Blocks pairing entirely and guides the candidate to install the PWA first.
function InstallGuide() {
  const ua        = navigator.userAgent || '';
  const isIOS     = /iPhone|iPad|iPod/i.test(ua);
  const isAndroid = /Android/i.test(ua);

  return (
    <section className="card install-guide">
      <div className="install-brand">
        <div className="install-brand__icon">📷</div>
        <h2>Install required</h2>
        <p className="muted small">
          The secondary camera must run as an <strong>installed app</strong>,
          not in a browser tab.
        </p>
      </div>

      <hr className="install-divider" />

      {isIOS && (
        <ol className="install-steps">
          <li><span className="install-num">1</span><span>Tap the <strong>Share</strong> button <span className="install-icon">⬆</span> at the bottom of Safari.</span></li>
          <li><span className="install-num">2</span><span>Scroll down and tap <strong>Add to Home Screen</strong> <span className="install-icon">＋</span>.</span></li>
          <li><span className="install-num">3</span><span>Tap <strong>Add</strong> in the top-right corner.</span></li>
          <li><span className="install-num">4</span><span>Open <strong>Sify 360° Proctor</strong> from your home screen.</span></li>
        </ol>
      )}

      {isAndroid && (
        <ol className="install-steps">
          <li><span className="install-num">1</span><span>Tap Chrome's menu <span className="install-icon">⋮</span> (top-right).</span></li>
          <li><span className="install-num">2</span><span>Tap <strong>Add to Home screen</strong>.</span></li>
          <li><span className="install-num">3</span><span>Tap <strong>Install</strong> in the prompt.</span></li>
          <li><span className="install-num">4</span><span>Open <strong>Sify 360° Proctor</strong> from your home screen.</span></li>
        </ol>
      )}

      {!isIOS && !isAndroid && (
        <p className="muted small">
          Open this page on your phone and install the app to your home screen.
        </p>
      )}

      <a className="btn btn--primary btn--lg install-link" href="/360poc/join/">
        View full install guide →
      </a>

      <p className="muted small" style={{ textAlign: 'center' }}>
        Already installed? Open the app from your home screen.
      </p>
    </section>
  );
}

// Parse the pairing params (sid + tok) out of a scanned/typed QR payload.
// The QR encodes the full secondary URL: `…/360poc/?sid=<id>&tok=<token>`.
// Returns the ready-to-emit token (URLSearchParams already percent-decodes it once;
// the token is base64url so no further decoding is needed).
function parsePairParams(decoded: string): { sid: string; tok: string } | null {
  let sid: string | null = null;
  let tok: string | null = null;
  try {
    const u = new URL(decoded);
    sid = u.searchParams.get('sid');
    tok = u.searchParams.get('tok');
  } catch {
    // Not a full URL — try to read a bare query string (e.g. "sid=…&tok=…").
    const q = decoded.includes('?') ? decoded.slice(decoded.indexOf('?') + 1) : decoded;
    const p = new URLSearchParams(q);
    sid = p.get('sid');
    tok = p.get('tok');
  }
  return sid && tok ? { sid, tok } : null;
}

// In-app QR scanner shown on the secondary device when it is opened WITHOUT a
// `?sid&tok` URL (i.e. the candidate opened the PWA directly instead of via an
// external camera app). Opens the rear camera, decodes the exam QR on the primary
// screen, and hands the parsed pairing params back to SecondaryView.
function QrScanGate({ onResult }: { onResult: (p: { sid: string; tok: string }) => void }) {
  const videoRef  = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef    = useRef<number | null>(null);
  const doneRef   = useRef(false);
  const [camState, setCamState] = useState<CamState>('idle');
  const [stream,   setStream]   = useState<MediaStream | null>(null);
  const [hint,     setHint]     = useState('');

  const stop = useCallback(() => {
    if (rafRef.current != null) { cancelAnimationFrame(rafRef.current); rafRef.current = null; }
    streamRef.current?.getTracks().forEach(t => t.stop());
    streamRef.current = null;
  }, []);

  const start = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) { setCamState('no_https'); return; }
    setCamState('requesting');
    setHint('');
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = s;
      setStream(s);          // attaching to <video> + starting the scan loop happens in the effect below
      setCamState('active');
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') setCamState('denied');
      else if (name === 'NotSupportedError' || name === 'SecurityError')  setCamState('no_https');
      else setCamState('error');
    }
  }, []);

  // Attach the stream to the <video> and run the decode loop once the element is mounted.
  useEffect(() => {
    const video = videoRef.current;
    if (!stream || !video) return;
    video.srcObject = stream;
    video.play().catch(() => {});

    const tick = () => {
      if (doneRef.current) return;
      if (video.readyState === video.HAVE_ENOUGH_DATA && video.videoWidth > 0) {
        const canvas = canvasRef.current ?? (canvasRef.current = document.createElement('canvas'));
        canvas.width  = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const result = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
          if (result?.data) {
            const parsed = parsePairParams(result.data);
            if (parsed) {
              doneRef.current = true;
              stop();
              onResult(parsed);
              return;
            }
            setHint('That QR isn’t an exam code — point at the QR on your exam screen.');
          }
        }
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);

    return () => { if (rafRef.current != null) { cancelAnimationFrame(rafRef.current); rafRef.current = null; } };
  }, [stream, onResult, stop]);

  // Start the camera on mount; fully tear down on unmount.
  useEffect(() => {
    start();
    return () => { doneRef.current = true; stop(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <section className="card card--center">
      <h2>Scan exam QR code</h2>
      <p className="muted small">Point your phone at the QR code shown on your exam screen.</p>

      {(camState === 'idle' || camState === 'requesting') && <p className="muted">Starting camera…</p>}

      {camState === 'active' && (
        <>
          <div className="qr-scan">
            <video ref={videoRef} autoPlay playsInline muted className="camera-preview" />
            <div className="qr-frame" />
          </div>
          {hint && <p className="muted small qr-hint">{hint}</p>}
        </>
      )}

      {camState === 'denied' && (
        <div className="cam-error">
          <h2>Camera permission denied</h2>
          <p className="muted">Open Settings → Camera → Allow, then retry.</p>
          <button className="btn btn--primary" onClick={start}>Retry</button>
        </div>
      )}
      {(camState === 'no_https' || camState === 'error') && (
        <div className="cam-error">
          <h2>Camera unavailable</h2>
          <p className="muted">Check HTTPS and camera permissions.</p>
          <button className="btn btn--primary" onClick={start}>Retry</button>
        </div>
      )}
    </section>
  );
}

function SecondaryView() {
  const [pairingState, setPairingState] = useState<PairingState>('connecting');
  const [sessionId,    setSessionId]    = useState<string | null>(null);
  const [camState,     setCamState]     = useState<CamState>('idle');
  const [facing,       setFacing]       = useState<'environment' | 'user'>('environment');
  const [stream,       setStream]       = useState<MediaStream | null>(null);
  const [rtcState,     setRtcState]     = useState<RtcState>('idle');
  const [scanState,    setScanState]    = useState<SecScanState>('waiting');
  const [scanTimeLeft, setScanTimeLeft] = useState(SCAN_DURATION);
  const [scanMotionOk, setScanMotionOk] = useState<boolean | null>(null); // null=not checked, false=not enough motion
  // v3.5.12 — guidance from the primary about THIS phone's own camera view.
  const [secHint,      setSecHint]      = useState<'no_face' | 'facing_phone' | 'ok' | null>(null);
  const [secAngleWarn, setSecAngleWarn] = useState(false); // true = phone at same angle as laptop
  const [lookingAway,  setLookingAway]  = useState(false);
  const [lookAwayDir,  setLookAwayDir]  = useState<LookAwayDirection | null>(null);
  const [terminated,   setTerminated]   = useState(false);
  // v3.5.3 — set true when scan upload sits in "uploading" longer than UPLOAD_TIMEOUT_MS,
  // so the candidate isn't stuck on a forever-spinner if the blob, the server, or the
  // primary's relay never gets back to us.
  const [uploadStalled, setUploadStalled] = useState(false);
  // True when running as an installed PWA (home-screen launch, standalone display mode).
  // False when opened in a regular phone browser.
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as { standalone?: boolean }).standalone === true;

  // Pairing params (sid + tok). From the URL if the app was opened via an external
  // scan (old flow); otherwise null → we show the in-app QR scanner (QrScanGate).
  const [pairParams,   setPairParams]   = useState<{ sid: string; tok: string } | null>(() => {
    const p = new URLSearchParams(window.location.search);
    const sid = p.get('sid');
    const tok = p.get('tok');
    return sid && tok ? { sid, tok } : null;
  });

  const videoRef        = useRef<HTMLVideoElement>(null);
  const socketRef       = useRef<Socket | null>(null);
  const pcRef           = useRef<RTCPeerConnection | null>(null);
  const sessionIdRef    = useRef<string | null>(null);
  const pendingOfferRef = useRef<RTCSessionDescriptionInit | null>(null);
  const scanRecorderRef = useRef<MediaRecorder | null>(null);
  const scanChunksRef   = useRef<Blob[]>([]);
  const scanTimerRef    = useRef<ReturnType<typeof setInterval> | null>(null);
  const scanCanvasRef   = useRef<HTMLCanvasElement | null>(null);
  const scanMotionRef   = useRef<number[]>([]);
  const scanLastFrameRef = useRef<ImageData | null>(null);
  const scanOrientCleanupRef = useRef<null | (() => void)>(null); // device-orientation listener teardown
  const recorderRef     = useRef<MediaRecorder | null>(null);
  const streamRef       = useRef<MediaStream | null>(null);
  const isPairedRef     = useRef(false);
  const camStartedRef   = useRef(false);
  const socketInitRef   = useRef(false);

  useEffect(() => { sessionIdRef.current = sessionId; }, [sessionId]);
  useEffect(() => { streamRef.current = stream; }, [stream]);

  // v3.5.3 — defensive timeout for "uploading" state.
  // The state is normally cleared by SCAN_OK or SCAN_ISSUES from the primary,
  // which depend on: (a) blob successfully reaching the server, (b) server
  // emitting ROOM_SCAN_DONE back to the room, (c) primary processing detections
  // and emitting one of the two responses. Any link in that chain failing leaves
  // the candidate on a forever-spinner. After 30s, surface a recovery card.
  useEffect(() => {
    if (scanState !== 'uploading') { setUploadStalled(false); return; }
    const timer = setTimeout(() => setUploadStalled(true), 30_000);
    return () => clearTimeout(timer);
  }, [scanState]);

  // ── Socket ──────────────────────────────────────────────────────────────────
  // Connect only once we have pairing params — either from the URL (external scan)
  // or from the in-app QR scanner. Until then, SecondaryView renders QrScanGate.
  //
  // socketInitRef guards against re-entry *within* a single mount lifecycle;
  // it is reset in the cleanup so React 18 StrictMode (and HMR) can correctly
  // re-create the socket on remount. Without the reset, StrictMode's
  // mount→cleanup→remount cycle would disconnect the first socket and then
  // block re-creation, leaving the secondary in a "ghost paired" state with
  // no live connection — symptom: phone stuck on "Waiting for scan request…"
  // forever because the relayed event never reaches its dead socket.
  useEffect(() => {
    if (!pairParams || socketInitRef.current) return;
    socketInitRef.current = true;
    const { sid, tok } = pairParams;
    const socket = createSocket('secondary');
    socketRef.current = socket;

    socket.on('connect', () => {
      sessionIdRef.current = sid;
      setSessionId(sid);
      if (!isPairedRef.current) setPairingState('pairing');
      socket.emit(SocketEvents.SESSION_JOIN, { token: tok } as SessionJoinPayload);
    });

    socket.on(SocketEvents.SESSION_PAIRED, () => {
      isPairedRef.current = true;
      setPairingState('active');
      if (!camStartedRef.current) {
        camStartedRef.current = true;
        startCamera('environment');
      }
    });

    socket.on('session:error', () => setPairingState('error'));

    socket.on(SocketEvents.SESSION_SCAN_REQUEST, (_p: ScanRequestPayload) => {
      setScanState('scanning');
      setScanTimeLeft(SCAN_DURATION);
      startScanInternal();
    });

    socket.on(SocketEvents.SESSION_SCAN_OK, (_p: ScanOkPayload) => {
      setScanState('front_cam');
      setSecHint(null);      // fresh face-check → clear any stale guidance
      setSecAngleWarn(false);
      switchToFrontCam();
    });

    socket.on(SocketEvents.SESSION_SCAN_ISSUES, (_p: ScanIssuesPayload) => {
      setScanState('issues');
      setSecHint(null);
    });

    socket.on(SocketEvents.SESSION_FACE_ALERT, (p: FaceAlertPayload) => {
      // v3.5.12 — the primary sends a per-hint guidance computed from THIS phone's
      // camera. Fall back to the old faceCount semantics for older primaries.
      setSecHint(p.hint ?? (p.faceCount === 0 ? 'no_face' : 'ok'));
      // v3.5.22 — angle warning: phone is at the same angle as the laptop camera.
      if (p.angleWarn !== undefined) setSecAngleWarn(p.angleWarn);
    });

    // Looking-away alert — show / clear banner on secondary
    socket.on(SocketEvents.SESSION_LOOKING_AWAY, (p: LookingAwayPayload) => {
      setLookingAway(p.active);
      setLookAwayDir(p.active ? (p.direction ?? null) : null);
    });

    // Session terminated — show message on secondary too
    socket.on(SocketEvents.SESSION_CLOSED, (_p: SessionClosedPayload) => {
      setTerminated(true);
    });

    socket.on(SocketEvents.RTC_OFFER, async (payload: RtcOfferPayload) => {
      if (!pcRef.current) { pendingOfferRef.current = payload.sdp; return; }
      try { await answerOffer(pcRef.current, payload.sdp, socket, payload.sessionId); }
      catch (err) { console.error('[secondary] offer error:', err); }
    });

    socket.on(SocketEvents.RTC_ICE, async (payload: RtcIcePayload) => {
      if (!pcRef.current || !payload.candidate) return;
      try { await pcRef.current.addIceCandidate(new RTCIceCandidate(payload.candidate)); }
      catch { /* stale */ }
    });

    return () => {
      socket.removeAllListeners();
      socket.disconnect();
      socketRef.current = null;
      // Allow a clean re-init on the next mount (StrictMode double-fire / HMR / pairParams change).
      socketInitRef.current = false;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pairParams]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = stream;
  }, [stream]);

  useEffect(() => {
    return () => { if (pcRef.current) { pcRef.current.close(); pcRef.current = null; } };
  }, []);

  useEffect(() => {
    if (camState !== 'active' || !stream) return;
    if (pcRef.current) {
      const senders = pcRef.current.getSenders();
      stream.getTracks().forEach(newTrack => {
        const sender = senders.find(s => s.track?.kind === newTrack.kind);
        if (sender) sender.replaceTrack(newTrack).catch(console.error);
        else        pcRef.current!.addTrack(newTrack, stream);
      });
      return;
    }
    const pc = new RTCPeerConnection(RTC_CONFIG);
    pcRef.current = pc;
    stream.getTracks().forEach(t => pc.addTrack(t, stream));
    pc.onicecandidate = (e) => {
      if (e.candidate && socketRef.current && sessionIdRef.current)
        socketRef.current.emit(SocketEvents.RTC_ICE, {
          sessionId: sessionIdRef.current, candidate: e.candidate.toJSON(),
        } as RtcIcePayload);
    };
    pc.onconnectionstatechange = () => {
      const s = pc.connectionState;
      if (s === 'connected')    setRtcState('connected');
      if (s === 'connecting')   setRtcState('connecting');
      if (s === 'disconnected') setRtcState('connecting');
      if (s === 'failed')       setRtcState('failed');
    };
    const pending = pendingOfferRef.current;
    const socket  = socketRef.current;
    const id      = sessionIdRef.current;
    if (pending && socket && id) {
      pendingOfferRef.current = null;
      answerOffer(pc, pending, socket, id).catch(console.error);
    }
  }, [camState, stream]);

  const startCamera = useCallback(async (facingMode: 'environment' | 'user') => {
    if (!navigator.mediaDevices?.getUserMedia) { setCamState('no_https'); return; }
    setCamState('requesting');
    try {
      streamRef.current?.getTracks().forEach(t => t.stop());
      const mediaStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      setFacing(facingMode);
      setStream(mediaStream);
      setCamState('active');
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') setCamState('denied');
      else if (name === 'NotSupportedError' || name === 'SecurityError')  setCamState('no_https');
      else setCamState('error');
    }
  }, []);

  const switchToFrontCam = useCallback(() => startCamera('user'), [startCamera]);

  const startScanInternal = useCallback(() => {
    const currentStream = streamRef.current;
    if (!currentStream || !videoRef.current) return;
    if (scanTimerRef.current) { clearInterval(scanTimerRef.current); scanTimerRef.current = null; }
    scanOrientCleanupRef.current?.();
    if (scanRecorderRef.current?.state !== 'inactive') scanRecorderRef.current?.stop();
    scanChunksRef.current = [];
    scanMotionRef.current = [];
    scanLastFrameRef.current = null;
    setScanMotionOk(null); // reset motion check state

    const mimeType = getSupportedMimeType();
    const rec = new MediaRecorder(currentStream, mimeType ? { mimeType } : undefined);
    rec.ondataavailable = (e) => { if (e.data.size > 0) scanChunksRef.current.push(e.data); };
    rec.start(500);
    scanRecorderRef.current = rec;

    // ── Pan-heading capture (v3.5.23) ────────────────────────────────────────
    // Stream this phone's orientation to the primary throughout the pan so it can
    // tag each room-camera screen detection with the angle it was seen at. The
    // primary clusters those headings: one dwelled-on screen → one cluster (no
    // false "multiple"), two screens at different positions → two clusters.
    scanOrientCleanupRef.current?.(); // clear any prior listener
    let lastHeadingEmit = 0;
    const onOrient = (e: DeviceOrientationEvent) => {
      // Prefer iOS absolute compass heading; else the (possibly relative) alpha —
      // either works since the primary only needs relative separation within a scan.
      const compass = (e as unknown as { webkitCompassHeading?: number }).webkitCompassHeading;
      const heading = typeof compass === 'number' ? compass
                    : typeof e.alpha === 'number'  ? e.alpha
                    : null;
      if (heading === null) return;
      const now = Date.now();
      if (now - lastHeadingEmit < 120) return; // ~8 Hz throttle
      lastHeadingEmit = now;
      const sid = sessionIdRef.current;
      if (sid) socketRef.current?.emit(SocketEvents.SESSION_SCAN_HEADING, { sessionId: sid, heading } as ScanHeadingPayload);
    };
    const attachOrient = () => window.addEventListener('deviceorientation', onOrient, true);
    // iOS 13+ gates orientation behind a permission prompt that must follow a user
    // gesture; there's none at scan time (the examiner triggers it remotely), so this
    // is best-effort. If denied/unsupported, no heading flows and the primary falls
    // back to single-frame screen detection (still correct, just no cross-position).
    const DOE = (window as unknown as { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } }).DeviceOrientationEvent;
    if (DOE && typeof DOE.requestPermission === 'function') {
      DOE.requestPermission().then(res => { if (res === 'granted') attachOrient(); }).catch(() => { /* denied */ });
    } else {
      attachOrient(); // Android Chrome / desktop — no explicit permission needed
    }
    scanOrientCleanupRef.current = () => {
      window.removeEventListener('deviceorientation', onOrient, true);
      scanOrientCleanupRef.current = null;
    };

    let remaining = SCAN_DURATION;
    setScanTimeLeft(remaining);

    // ── Motion detection: capture frames every 2 s and compare ───────────
    let lastMotionCheck = Date.now();
    const motionCheckInterval = setInterval(() => {
      const now = Date.now();
      if (now - lastMotionCheck > SCAN_FRAME_SAMPLE_MS) {
        lastMotionCheck = now;
        if (!videoRef.current) return;

        // Get canvas or create it
        let canvas = scanCanvasRef.current;
        if (!canvas) {
          canvas = document.createElement('canvas');
          canvas.width = videoRef.current.videoWidth || 320;
          canvas.height = videoRef.current.videoHeight || 240;
          scanCanvasRef.current = canvas;
        }

        try {
          const ctx = canvas.getContext('2d');
          if (!ctx) return;
          ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
          const frameData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const motion = getFrameDifference(scanLastFrameRef.current, frameData);
          scanMotionRef.current.push(motion);
          scanLastFrameRef.current = frameData;
        } catch { /* ignore frame capture error */ }
      }
    }, 100); // check every 100ms, but only sample every 2s

    scanTimerRef.current = setInterval(() => {
      remaining--;
      setScanTimeLeft(remaining);
      if (remaining > 0) return;

      // ── Scan complete: analyze motion ───────────────────────────────
      clearInterval(scanTimerRef.current!);
      clearInterval(motionCheckInterval);
      scanTimerRef.current = null;
      scanOrientCleanupRef.current?.(); // stop streaming pan heading

      // Calculate average motion
      const motionSamples = scanMotionRef.current;
      const avgMotion = motionSamples.length > 0
        ? motionSamples.reduce((a, b) => a + b, 0) / motionSamples.length
        : 0;
      const motionPassed = avgMotion > SCAN_MOTION_THRESHOLD;
      setScanMotionOk(motionPassed);

      console.log(`[scan] motion samples=${motionSamples.length} avg=${(avgMotion*100).toFixed(1)}% threshold=${(SCAN_MOTION_THRESHOLD*100).toFixed(0)}% pass=${motionPassed}`);

      rec.onstop = async () => {
        // If motion was insufficient, show retry message (don't upload yet)
        if (!motionPassed) {
          setScanState('waiting');
          return;
        }

        setScanState('uploading');
        const blob = new Blob(scanChunksRef.current, { type: mimeType || 'video/webm' });
        const sid  = sessionIdRef.current;
        if (sid) {
          // v3.5.4 — upload the scan blob via HTTP POST instead of a single
          // socket.emit. On weak mobile connections the WS-emit silently dropped
          // multi-MB binaries; HTTP gives us status codes, browser-managed
          // retries at the transport layer, and a clean failure path the UI
          // can react to. Server emits ROOM_SCAN_DONE over the room/proctors
          // room after saving, so the primary's existing scan→processing
          // state machine still drives the rest of the flow.
          try {
            const resp = await fetch(`${API_BASE}/recordings/${sid}/scan`, {
              method:  'POST',
              headers: { 'Content-Type': 'application/octet-stream' },
              body:    blob,
            });
            if (!resp.ok) {
              const txt = await resp.text().catch(() => '');
              console.error(`[scan-upload] HTTP ${resp.status} ${resp.statusText} ${txt}`);
            } else {
              console.log(`[scan-upload] ok size=${blob.size}b`);
            }
          } catch (err) {
            console.error('[scan-upload] network error:', err);
          }
        }
        const s = streamRef.current;
        if (s) {
          recorderRef.current = startChunkedRecorder(s, (chunk, idx) => {
            const id = sessionIdRef.current;
            if (id && socketRef.current)
              socketRef.current.emit(SocketEvents.RECORDING_CHUNK, {
                sessionId: id, role: 'secondary', chunkIndex: idx, chunk, ts: Date.now(),
              } as RecordingChunkPayload);
          });
        }
      };
      if (rec.state !== 'inactive') rec.stop();
    }, 1000);
  }, []);

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach(t => t.stop());
      if (scanTimerRef.current) clearInterval(scanTimerRef.current);
      if (scanRecorderRef.current?.state !== 'inactive') scanRecorderRef.current?.stop();
      if (recorderRef.current?.state    !== 'inactive') recorderRef.current?.stop();
    };
  }, []);

  const badgeClass: Record<PairingState, string> = {
    connecting: 'badge--connecting', pairing: 'badge--connecting',
    active: 'badge--connected', error: 'badge--err',
  };
  const badgeLabel: Record<PairingState, string> = {
    connecting: 'Connecting…', pairing: 'Pairing…', active: 'Monitoring', error: 'Error',
  };

  // ── Return to the in-app QR scanner (v3.5.9) ────────────────────────────────
  // From the terminated screen, let the candidate start over and pair a fresh
  // session. Tear down the camera + WebRTC + recorders, drop the pairing params
  // (which runs the socket-cleanup effect and disconnects), and clear any sid/tok
  // from the URL so a reload won't silently re-pair to the dead session. Setting
  // pairParams=null re-renders SecondaryView into <QrScanGate>.
  const resetToQrScanner = useCallback(() => {
    streamRef.current?.getTracks().forEach(t => t.stop());
    setStream(null);
    if (pcRef.current) { pcRef.current.close(); pcRef.current = null; }
    if (scanTimerRef.current) { clearInterval(scanTimerRef.current); scanTimerRef.current = null; }
    scanOrientCleanupRef.current?.();
    if (scanRecorderRef.current?.state !== 'inactive') scanRecorderRef.current?.stop();
    if (recorderRef.current?.state    !== 'inactive') recorderRef.current?.stop();
    isPairedRef.current   = false;
    camStartedRef.current = false;
    sessionIdRef.current  = null;
    pendingOfferRef.current = null;
    try { window.history.replaceState(null, '', window.location.pathname); } catch { /* ignore */ }
    setTerminated(false);
    setSessionId(null);
    setCamState('idle');
    setScanState('waiting');
    setSecHint(null);
    setSecAngleWarn(false);
    setLookingAway(false);
    setLookAwayDir(null);
    setUploadStalled(false);
    setPairingState('connecting');
    setPairParams(null); // → SecondaryView renders <QrScanGate>; socket effect cleans up
  }, []);

  // Session terminated overlay takes full screen
  if (terminated) {
    return (
      <div className="app">
        <header className="app__header">
          <SifyLogo />
          <UpdateButton />
        </header>
        <main className="app__main">
          <div className="freeze-overlay">
            <div className="freeze-box freeze-box--terminated">
              <div style={{ fontSize: 52, marginBottom: 12 }}>🚫</div>
              <h2>Session Terminated</h2>
              <p>Your exam session has been terminated due to repeated violations.</p>
              <p className="muted small">Please contact your examiner.</p>
              <button className="btn btn--primary" style={{ marginTop: 16 }} onClick={resetToQrScanner}>
                ⟲ Scan a new QR code
              </button>
            </div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="app">
      <header className="app__header">
        <SifyLogo />
        <div className="app__header-right">
          <UpdateButton />
          <span className={`badge ${badgeClass[pairingState]}`}>{badgeLabel[pairingState]}</span>
        </div>
      </header>
      <main className="app__main">

        {/* Browser mode: block pairing entirely — candidate must use the installed PWA. */}
        {!isStandalone && <InstallGuide />}

        {/* No pairing token yet → scan the exam QR in-app (rear camera). */}
        {isStandalone && !pairParams && <QrScanGate onResult={setPairParams} />}

        {isStandalone && pairParams && pairingState === 'error' && (
          <section className="card">
            <h2>Connection Error</h2>
            <p className="muted">Invalid or missing session link. Ask the examiner to regenerate the QR code.</p>
          </section>
        )}

        {isStandalone && pairParams && pairingState !== 'error' && pairingState !== 'active' && (
          <section className="card card--center">
            <p className="muted">Connecting to exam session…</p>
            {sessionId && <p className="muted small"><code>{sessionId}</code></p>}
          </section>
        )}

        {isStandalone && pairParams && pairingState === 'active' && (
          <>
            {camState === 'active' && (
              <video ref={videoRef} autoPlay playsInline muted className="camera-preview" />
            )}

            {camState === 'idle'      && <section className="card card--center"><p className="muted">Camera starting…</p></section>}
            {camState === 'requesting'&& <section className="card card--center"><p className="muted">Requesting camera…</p></section>}
            {camState === 'denied'    && (
              <section className="card cam-error">
                <h2>Camera permission denied</h2>
                <p className="muted">Open Settings → Camera → Allow, then retry.</p>
                <button className="btn btn--primary" onClick={() => startCamera(facing)}>Retry</button>
              </section>
            )}
            {(camState === 'no_https' || camState === 'error') && (
              <section className="card cam-error">
                <h2>Camera unavailable</h2>
                <p className="muted">Check HTTPS and camera permissions.</p>
                <button className="btn btn--primary" onClick={() => startCamera(facing)}>Retry</button>
              </section>
            )}

            {camState === 'active' && scanState === 'waiting' && (
              <section className="card card--center">
                <span className="badge badge--connecting pulse">Waiting for scan request…</span>
                <p className="muted small">The examiner will start the 360° scan.</p>
              </section>
            )}

            {camState === 'active' && scanState === 'scanning' && (
              <section className="card">
                <div className="scan-progress">
                  <p className="scan-progress__label">
                    🎥 Slowly pan the camera 360° around the room —{' '}
                    <strong style={{ color: 'var(--sify-green)' }}>{scanTimeLeft}s</strong> remaining
                  </p>
                  <div className="scan-progress__bar-wrap">
                    <div className="scan-progress__bar" style={{ width: `${((SCAN_DURATION - scanTimeLeft) / SCAN_DURATION) * 100}%` }} />
                  </div>
                </div>
              </section>
            )}

            {/* Motion check failed: panning was not sufficient */}
            {camState === 'active' && scanState === 'waiting' && scanMotionOk === false && (
              <section className="card card--err card--center">
                <span style={{ fontSize: 28, marginBottom: 8 }}>📍</span>
                <p><strong>Panning is not done</strong></p>
                <p className="muted small">Slowly move the phone 360° around the room while scanning. Camera movement must be continuous.</p>
                <button
                  className="btn btn--primary"
                  onClick={() => { setScanMotionOk(null); setScanState('scanning'); startScanInternal(); }}
                  style={{ marginTop: 12 }}
                >
                  Retry Scan
                </button>
              </section>
            )}

            {camState === 'active' && scanState === 'uploading' && !uploadStalled && (
              <section className="card card--center">
                <div className="spinner" />
                <p className="muted">Uploading scan… please wait.</p>
              </section>
            )}

            {camState === 'active' && scanState === 'uploading' && uploadStalled && (
              <section className="card card--warn card--center">
                <p>⚠️ Upload is taking longer than expected.</p>
                <p className="muted small">
                  Network may be slow, or the examiner's screen may not have responded yet.
                  Ask the examiner to retry the 360° scan, or tap below to reset and wait again.
                </p>
                <button
                  className="btn btn--primary"
                  onClick={() => { setScanState('waiting'); setUploadStalled(false); }}
                >
                  Reset and wait for new scan request
                </button>
              </section>
            )}

            {camState === 'active' && scanState === 'issues' && (
              <section className="card card--warn card--center">
                <p>⚠️ Issues found in room scan.</p>
                <p className="muted small">Remove prohibited items, then wait for the examiner to retry.</p>
              </section>
            )}

            {camState === 'active' && scanState === 'front_cam' && (
              <>
                <section className="card card--center" style={{ borderColor: 'rgba(157,197,20,.4)', background: 'rgba(157,197,20,.04)' }}>
                  <p>✅ Room scan passed! Front camera active.</p>
                  <p className="muted small">Keep the phone facing you throughout the exam.</p>
                </section>

                {/* v3.5.22 — angle warning has priority; facing-phone and no-face are
                    shown only when the angle is ok. All driven by SESSION_FACE_ALERT. */}
                {secAngleWarn ? (
                  <div className="alert alert--angle-phone" role="alert">
                    {/* Animated SVG phone — rocks to the side like a GIF showing reposition */}
                    <svg className="phone-rock-anim" viewBox="0 0 44 54" width="36" height="44" fill="none" aria-hidden="true">
                      {/* phone body that tilts */}
                      <g className="phone-rock-anim__body">
                        <rect x="8" y="2" width="20" height="36" rx="4" stroke="currentColor" strokeWidth="2.2" />
                        <line x1="13" y1="7" x2="23" y2="7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity="0.6" />
                        <circle cx="18" cy="34" r="2.8" stroke="currentColor" strokeWidth="1.6" opacity="0.6" />
                        <rect x="11" y="11" width="14" height="18" rx="1.5" stroke="currentColor" strokeWidth="1.2" opacity="0.3" />
                      </g>
                      {/* arc arrow fades in when phone is tilted — "go this way" */}
                      <g className="phone-rock-anim__arrow" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M 31 14 Q 40 20 33 30" strokeWidth="1.4" strokeDasharray="2.5 2" fill="none" />
                        <polyline points="30,28 33,31 36,27" strokeWidth="1.4" />
                      </g>
                    </svg>
                    <div className="alert__text">
                      <span className="alert__title">Move phone to a different position</span>
                      <span className="alert__body">Place 30–45° to the side of the laptop</span>
                    </div>
                  </div>
                ) : secHint === 'facing_phone' ? (
                  <div className="alert alert--warn" role="alert">
                    👀 Please face the laptop / primary device — don't look at this phone.
                  </div>
                ) : secHint === 'no_face' ? (
                  <div className="alert alert--danger" role="alert">
                    ⚠️ Face not visible on the secondary camera.
                  </div>
                ) : null}
              </>
            )}

            {camState === 'active' && scanState === 'monitoring' && (
              <>
                {lookingAway && (
                  <div className="looking-away-banner looking-away-banner--secondary" role="alert">
                    👀 {lookAwayDir ? `${lookAwayLabel(lookAwayDir)} — ` : ''}Face the laptop
                  </div>
                )}
                <section className="card card--center">
                  <p>✅ Exam in progress — stay in frame.</p>
                  <p className="muted small">Keep this phone propped facing you. Do not move it.</p>
                  <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                    Stream: <strong>{rtcState}</strong> &nbsp;·&nbsp; <span style={{ color: 'var(--ok)' }}>⏺ recording</span>
                  </span>
                </section>
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}

// ─── Root ──────────────────────────────────────────────────────────────────────
export default function App() {
  const role = detectRole();
  return role === 'primary' ? <PrimaryView /> : <SecondaryView />;
}
