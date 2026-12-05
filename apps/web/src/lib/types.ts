export interface FlagStatus   { count: number; threshold: number; remaining: number; }
export interface FlagSnapshot { ts: number; frame: string; source: 'primary' | 'secondary'; }

// A single frame for the chronological exam evidence timeline (v3.5.32), covering
// BOTH counted violations (no_face, multi_face, ...) and advisory-only signals
// (looking-away, camera-angle changes, phone movement) that never count toward
// termination. label/icon are resolved at CAPTURE time (from FLAG_CONFIG for
// violations, or a small local advisory config) so the render side needs no
// lookup logic — `kind` alone decides the visual treatment.
export type TimelineKind = 'violation' | 'advisory';
export interface TimelineSnapshot extends FlagSnapshot {
  kind:  TimelineKind;
  label: string;
  icon:  string;
}

// Live per-camera detection inputs feeding the counted violations, published to
// the debug panel once per exam tick (v3.5.35) — shows WHY a flag is or isn't
// about to fire (raw/de-duped counts, live sustain streaks), not just the
// after-the-fact server-acked counter the flag cards already display.
export interface DebugFlagCameraInputs {
  personCount: number;      // raw COCO person count (no_face uses this @0.55)
  distinctPeople: number;   // de-duplicated person count (multi_face uses this)
  phones: number;
  devices: number;
  noFaceStreak: number;
  multiFaceStreak: number;
}
export interface DebugFlagInputs {
  primary:   DebugFlagCameraInputs;
  secondary: DebugFlagCameraInputs;
}

// Matches @tensorflow-models/coco-ssd DetectedObject
export interface DetectedObject {
  class: string;
  score: number;
  bbox: [number, number, number, number];
}

export type RtcState = 'idle' | 'connecting' | 'connected' | 'failed';

export type PrimaryState =
  | 'idle' | 'loading' | 'waiting' | 'paired'
  | 'scanning' | 'processing' | 'scan_issues'
  | 'front_cam' | 'ready' | 'exam'
  | 'frozen' | 'terminated' | 'error';

// Secondary-device (phone) state machine — shared between SecondaryView and
// QrScanGate (both need CamState for the camera permission/lifecycle states).
export type PairingState  = 'connecting' | 'pairing' | 'active' | 'error';
export type CamState      = 'idle' | 'requesting' | 'active' | 'denied' | 'no_https' | 'error';
// 'ready_to_scan' (v3.5.31): the examiner requested a scan, but the phone waits
// for an explicit tap before starting — required to unlock the iOS orientation-
// sensor permission (which must follow a real user gesture) so the pan-rotation
// check in Fix 3 actually gets sensor data.
export type SecScanState  = 'waiting' | 'ready_to_scan' | 'scanning' | 'uploading' | 'issues' | 'front_cam' | 'monitoring';
