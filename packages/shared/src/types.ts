export type DeviceRole    = 'primary' | 'secondary' | 'proctor';
export type SessionStatus = 'waiting' | 'active' | 'ended';
export type UnpairReason  = 'network_drop' | 'battery' | 'phone_restart' | 'camera_issue' | 'other';

// Flags tracked during the live exam — defined in packages/shared/flags.json.
import type { ExamFlagType } from './flags.js';
export type { ExamFlagType };

// Which way the candidate's head is turned when looking away from the screen.
export type LookAwayDirection = 'left' | 'right' | 'up' | 'down';

export interface HealthPingPayload {
  ts: number;
  from: DeviceRole | 'unknown';
}

export interface HealthPongPayload {
  serverTs: number;
  echoedFrom: DeviceRole | 'unknown';
}

export interface SessionJoinPayload {
  token: string;
}

export interface SessionPairedPayload {
  sessionId: string;
  pairedAt: number;
}

export interface SessionUnpairedPayload {
  sessionId: string;
  reason: 'disconnect';
}

export interface RepairPayload {
  sessionId: string;
  reason: UnpairReason;
  notes?: string;
}

// ── WebRTC signaling ──────────────────────────────────────────────────────────
export interface RtcSdpInit {
  type: 'offer' | 'answer' | 'pranswer' | 'rollback';
  sdp?: string;
}
export interface RtcIceCandidateInit {
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}
export interface RtcOfferPayload  { sessionId: string; sdp: RtcSdpInit }
export interface RtcAnswerPayload { sessionId: string; sdp: RtcSdpInit }
export interface RtcIcePayload    { sessionId: string; candidate: RtcIceCandidateInit | null }
// Secondary → primary: "my connection is broken, please re-offer with an ICE
// restart". Only the offerer (primary) can initiate a WebRTC ICE restart, so
// the phone signals instead of waiting helplessly. (v3.5.31)
export interface RtcRestartRequestPayload { sessionId: string }

// ── Recording ─────────────────────────────────────────────────────────────────
export interface RecordingChunkPayload {
  sessionId: string;
  role: 'primary' | 'secondary';
  chunkIndex: number;
  chunk: ArrayBuffer;   // ArrayBuffer on client; arrives as Buffer on server
  ts: number;
}

export interface RoomScanPayload {
  sessionId: string;
  blob: ArrayBuffer;
}

// ── AI flags (general, relayed to proctor) ────────────────────────────────────
export interface AiFlagPayload {
  sessionId: string;
  source: 'primary' | 'secondary';
  label: string;
  confidence: number;
  ts: number;
}

// ── Exam flag counting (threshold-based session termination) ──────────────────
export interface ExamFlagPayload {
  sessionId:  string;
  flagType:   ExamFlagType;
  source:     'primary' | 'secondary';
  threshold:  number;   // configurable per flag; server stores in DB
  ts:         number;
}

export interface ExamFlagAckPayload {
  sessionId:  string;
  /** Which device raised it — lets the laptop snapshot the phone feed for phone flags. */
  source?:    'primary' | 'secondary';
  flagType:   ExamFlagType;
  count:      number;   // current total count for this flag in this session
  threshold:  number;
  remaining:  number;   // threshold - count
}

export interface SessionClosedPayload {
  sessionId:  string;
  reason:     'flag_limit_reached';
  flagType:   ExamFlagType;
  flagCount:  number;
}

// ── Scan-gated flow ───────────────────────────────────────────────────────────
export interface ScanRequestPayload { sessionId: string; }
export interface ScanOkPayload      { sessionId: string; }

export interface ScanIssuesPayload {
  sessionId: string;
  issues: Array<{ label: string; confidence: number; source: 'primary' | 'secondary' }>;
  frames: string[]; // base64 JPEG data-URLs
}

export interface FaceAlertPayload {
  sessionId: string;
  faceCount: number;
  // Guidance for the SECONDARY (phone) device, computed by the primary from the
  // phone's own camera feed (v3.5.12):
  //   'no_face'      → no person visible in the phone's camera → "face not detected".
  //   'facing_phone' → candidate is looking AT the phone (>2s) → "look at the laptop".
  //   'ok'           → nothing to show / clear any current banner.
  hint?: 'no_face' | 'facing_phone' | 'ok';
  /** Laptop camera cannot see the face (≈2 s) — shown on both devices. */
  primaryNoFace?: boolean;
  /** Phone camera cannot see the person (≈2 s) — shown on both devices. */
  secondaryNoFace?: boolean;
  // true when the camera-angle check determines the phone is at the same angle as
  // the laptop (v3.5.22) — phone must be repositioned. Takes priority over hint.
  angleWarn?: boolean;
  // true once "Take Exam" has been clicked on the primary (v3.5.36). The
  // 'facing_phone' hint ("please face the laptop") only makes sense once the
  // exam is actually running — during face-check the candidate is EXPECTED to
  // look at the phone sometimes (e.g. while reading the angle-check UI), so it
  // was a confusing false alarm there.
  examActive?: boolean;
}

// ── 360° scan pan-heading (secondary → primary, v3.5.23) ────────────────────────
// Streamed ~8 Hz while the phone pans the room. `heading` is the device-orientation
// reading (degrees, 0–360) — absolute compass when available, else the relative
// alpha. The primary clusters screen detections by heading so a single screen
// dwelled on across many frames forms ONE cluster, while two screens at different
// pan positions form two — replacing the time-based window tracker that
// false-flagged a single lingering laptop as "multiple".
export interface ScanHeadingPayload {
  sessionId: string;
  heading: number;   // degrees, 0–360
}

// ── Looking-away alert (real-time banner; ALSO counts via EXAM_FLAG since v3.5.24) ─
export interface LookingAwayPayload {
  sessionId: string;
  active: boolean;   // true = candidate started looking away; false = resolved
  direction?: LookAwayDirection; // which way the head is turned (when active)
}

// ── Room-camera pause (secondary → primary/proctor, v3.5.29) ────────────────────
// The secondary's tab was backgrounded or the phone screen locked while it should be
// monitoring the room. Video capture pauses on most mobile browsers when this happens,
// but the WebRTC connection can keep reporting "connected" — without this signal the
// room silently stops being watched. Real-time notification only, like looking-away.
export interface RoomPausedPayload {
  sessionId: string;
  active: boolean; // true = room camera paused (backgrounded/locked); false = resumed
}

// ── Phone-movement signal during the exam (secondary → primary, v3.5.34) ────────
// Orientation-sensor-based: fires when the phone's heading deviates from its
// established baseline past a threshold, meaning it was physically picked up
// or repositioned. Advisory only — triggers an immediate vision-based
// camera-angle re-check on the primary rather than counting anything itself.
export interface PhoneMovedPayload {
  sessionId: string;
  headingDelta: number; // degrees deviated from the baseline heading
}

// ── Phone health (secondary → primary + proctors) ──────────────────────────────
// 'weak' = the phone's video upload is bandwidth-limited or its network is not
// validated; 'offline' is only ever seen after a reconnect, describing the gap.
export type NetworkQuality = 'good' | 'weak' | 'offline';
/** Camera too dark (mean luma 0-255 below the limit for ~2 s), or recovered. */
export interface LightingPayload {
  sessionId: string;
  source:    'primary' | 'secondary';
  dark:      boolean;
  luma:      number;
}

export interface DeviceStatusPayload {
  sessionId: string;
  batteryPct: number;  // 0–100
  charging: boolean;
  network: NetworkQuality;
}
