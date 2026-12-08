import { useEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import { type Socket } from 'socket.io-client';
import {
  SocketEvents,
  type ExamFlagType, type ExamFlagPayload, type FaceAlertPayload,
  type LookingAwayPayload, type LookAwayDirection,
} from '@360/shared';
import type { DetectedObject, PrimaryState, FlagSnapshot, TimelineSnapshot, DebugFlagInputs } from '../lib/types.js';
import type { FacePose, ScreenTrack } from '../lib/detection.js';
import {
  readFacePose, distinctPersonCount, distinctScreenCount,
  distinctObjectBoxes, updateScreenTracks, signatureDistance,
  itestFaceYawPitch, movenetHeadTurn, median,
} from '../lib/detection.js';
import { drawBoxes, captureVideoFrame, captureVideoFrameWithBoxes, frameSignature } from '../lib/media.js';
import {
  SCAN_PERSON_PRESENCE_SCORE, SCAN_THREAT_MIN_SCORE, SCAN_THREAT_DEFAULT_SCORE, SCAN_DETECT_INTERVAL_MS,
  FLAG_ALERT_MESSAGE, FLAG_CLEAR_RESET_TICKS,
  FRONTAL_RATIO_MARGIN, FACE_STREAK_REQ,
  ANGLE_SAMPLE_INTERVAL_MS, ANGLE_EYERATIO_GAP, ANGLE_SAMPLE_WINDOW, ANGLE_MIN_SAMPLES, ANGLE_CONFIRM_TIMEOUT_MS, ANGLE_SAME_TIMEOUT_MS,
  NO_FACE_SUSTAIN_TICKS, FACE_MISSING_TICKS,
  DIRECT_EYE_RATIO, DIRECT_MAX_YAW, DIRECT_RATIO_MARGIN, DIRECT_GAZE_MS,
  MULTI_FACE_MIN_SCORE, PERSON_MERGE_IOU, PERSON_MERGE_CONTAIN,
  MULTI_FACE_MIN_SCORE_SEC, PERSON_MERGE_IOU_SEC, PERSON_MERGE_CONTAIN_SEC,
  MULTI_FACE_SUSTAIN_TICKS, MULTI_FACE_SUSTAIN_TICKS_SEC, NO_FACE_SUSTAIN_TICKS_SEC,
  DETECT_TICK_MS, DETECT_FLAG_COOLDOWN_MS,
  ITEST_PERSON_SCORE, ITEST_PHONE_SCORE, ITEST_DEVICE_SCORE,
  MOBILE_SUSTAIN_TICKS, DEVICE_SUSTAIN_TICKS,
  LA_GAZE_LOOP_MS, LA_DETECT_SCORE, LA_INPUT_SIZE, LA_YAW_DELTA, LA_PITCH_DELTA, LA_LEAN_YAW, LA_LEAN_FRESH_MS,
  LA_CALIB_MS, LA_CALIB_MIN_SAMPLES, LA_BASE_WINDOW_MS, LA_BASE_MIN_SAMPLES, LA_SUSTAIN, LA_CLEAR,
  POSE_LOOP_MS, POSE_FRESH_MS, POSE_KP_SCORE, HEAD_FWD_RATIO, HEAD_AWAY_RATIO,
  ROOM_STALE_TICKS, SCAN_ABSENT_STREAK_SAMPLES, ADVISORY_CONFIG, FLAG_CONFIG,
  SCAN_SCENE_GRID_W, SCAN_SCENE_GRID_H, SCAN_SCENE_KEYFRAME_DIST,
  SCAN_LAPTOP_SEEN_MIN_SCORE,
  SCREEN_TRACK_IOU, SCREEN_TRACK_IOU_MAX_GAP, SCREEN_TRACK_HEADING_DEG, SCREEN_TRACK_NEW_HEADING_DEG, SCREEN_TRACK_GAP_TICKS,
} from '../lib/constants.js';

type ScanDetection = { label: string; confidence: number; source: 'primary' | 'secondary'; frame: string | null; count: number };
type ScreenWindow = { sightings: number[]; peakSimul: number; peakFrames: number; bestFrame: string | null; bestScore: number };
type DebugVals = {
  pYaw: number | null; sYaw: number | null; diff: number | null; facing: boolean | null;
  pEyeR: number | null; sEyeR: number | null; pFrontal: boolean | null; sFrontal: boolean | null;
  pPitch: number | null; pitchBase: number | null;
};

export interface DetectionLoopParams {
  webrtcActiveState: boolean;

  // DOM refs
  localVideoRef: RefObject<HTMLVideoElement>;
  remoteVideoRef: RefObject<HTMLVideoElement>;
  localCanvasRef: RefObject<HTMLCanvasElement>;
  remoteCanvasRef: RefObject<HTMLCanvasElement>;

  // Connection / session refs
  socketRef: MutableRefObject<Socket | null>;
  sessionIdRef: MutableRefObject<string | null>;
  stateRef: MutableRefObject<PrimaryState>;
  pcRef: MutableRefObject<RTCPeerConnection | null>;

  // Frozen room-feed detection refs (v3.5.31)
  roomStaleRef: MutableRefObject<boolean>;
  lastFramesDecodedRef: MutableRefObject<number | null>;
  roomStaleStreakRef: MutableRefObject<number>;

  // Interval / busy-guard refs
  detectionRef: MutableRefObject<ReturnType<typeof setInterval> | null>;
  scanDetectRef: MutableRefObject<ReturnType<typeof setInterval> | null>;
  scanBusyRef: MutableRefObject<boolean>;
  detectBusyRef: MutableRefObject<boolean>;

  // Exam-flag debounce/streak refs
  lastFlagRef: MutableRefObject<Record<string, number>>;
  flagClearRef: MutableRefObject<Record<string, number>>;
  flagThresholdsRef: MutableRefObject<Record<ExamFlagType, number>>;
  noFaceStreakRef: MutableRefObject<Record<string, number>>;
  multiFaceStreakRef: MutableRefObject<Record<string, number>>;

  // 360°-scan aggregation refs
  scanDetectionsRef: MutableRefObject<ScanDetection[]>;
  scanPrimaryFramesRef: MutableRefObject<number>;
  scanPrimaryPersonFramesRef: MutableRefObject<number>;
  scanScreenWindowRef: MutableRefObject<ScreenWindow>;
  scanHeadingRef: MutableRefObject<number | null>;
  // Seat-check during the scan (v3.5.31)
  scanAbsentStreakRef: MutableRefObject<number>;
  scanLeftSeatRef: MutableRefObject<boolean>;
  scanLeftSeatFrameRef: MutableRefObject<string | null>;
  // Scan hardening (v3.5.40): screen tracker (Layer 3), laptop-visibility
  // requirement, and scene-diversity keyframes. All reset per scan by
  // resetScanAccumulators in PrimaryView.
  scanTickRef: MutableRefObject<number>;                    // fast-loop tick counter this scan
  scanScreenTracksRef: MutableRefObject<ScreenTrack[]>;     // cross-frame screen identities
  scanLastAnyScreenTickRef: MutableRefObject<number>;       // last tick ANY screen was seen
  scanLaptopFramesRef: MutableRefObject<number>;            // ticks with ≥1 screen @ lenient floor
  scanSceneKeyframesRef: MutableRefObject<Float32Array[]>;  // distinct scene signatures

  // Face-check / angle-check refs
  faceApiRef: MutableRefObject<any>;
  debugRef: MutableRefObject<boolean>;
  faceStreakRef: MutableRefObject<number>;
  angleOkRef: MutableRefObject<boolean | null>;
  lastAngleCheckRef: MutableRefObject<number>;
  angleSamplesRef: MutableRefObject<boolean[]>;
  angleConfirmStartRef: MutableRefObject<number>;
  // Latch: set once the same-angle timeout gives up during face-check, so a
  // continuing "same angle" verdict stops re-blocking. Cleared on reposition
  // (a recovered "different" verdict) or face loss. (v3.5.38)
  angleGaveUpRef: MutableRefObject<boolean>;
  angleRecheckUntilRef: MutableRefObject<number>;
  pitchBaselineRef: MutableRefObject<number | null>;
  lastPPoseRef: MutableRefObject<FacePose | null>;
  lastSPoseRef: MutableRefObject<FacePose | null>;
  lastYawTimeRef: MutableRefObject<number>;
  // Dedicated tracker for the mid-exam angle alert (v3.5.39) — deliberately
  // separate from angleOkRef, which gets nulled between verdicts (fast-recovery
  // reset, SESSION_PHONE_MOVED) while the vote buffer refills. Comparing against
  // THAT caused the "✅ Camera angle OK" recovery alert to silently never fire.
  lastAlertedAngleOkRef: MutableRefObject<boolean | null>;

  // Secondary-device ("facing the phone") guidance refs
  facingPhoneRef: MutableRefObject<boolean>;
  secFacingSinceRef: MutableRefObject<number>;
  lastSecHintRef: MutableRefObject<'no_face' | 'facing_phone' | 'ok'>;
  lastSecAngleWarnRef: MutableRefObject<boolean>;
  // Re-emit SESSION_FACE_ALERT promptly when the exam starts even if hint/angleWarn
  // didn't change this tick (v3.5.36) — otherwise the phone could wait up to 1s.
  lastSecExamActiveRef: MutableRefObject<boolean>;

  // Looking-away refs
  lookingAwayStreakRef: MutableRefObject<number>;
  lookingAwayActiveRef: MutableRefObject<boolean>;
  lookingAwayDirRef: MutableRefObject<LookAwayDirection | null>;

  // State setters
  setAiLoadError: (v: boolean) => void;
  setAiReady: (v: boolean) => void;
  setDebugVals: (v: DebugVals) => void;
  setFaceCount: (v: number) => void;
  setFaceStreak: (v: number) => void;
  setExamEnabled: (v: boolean) => void;
  setAngleOk: (v: boolean | null) => void;
  // True only when angleOk came from a REAL majority-vote verdict, not the
  // poseError/timeout fallbacks (which also set angleOk=true but never
  // actually measured anything). Drives the face-check "verified" wording. (v3.5.36)
  setAngleVerified: (v: boolean) => void;
  setState: (v: PrimaryState) => void;
  setLookingAway: (v: boolean) => void;
  setLookingAwayDir: (v: LookAwayDirection | null) => void;
  setFacingPhone: (v: boolean) => void;
  // Face-not-visible per camera, shown on BOTH devices during the exam. (v3.5.47)
  setFaceMissing: (v: { primary: boolean; secondary: boolean }) => void;
  setFlagSnapshots: (updater: (prev: Partial<Record<ExamFlagType, FlagSnapshot[]>>) => Partial<Record<ExamFlagType, FlagSnapshot[]>>) => void;

  // Candidate-facing alert, owned by the caller (feeds the exam banner + event log)
  showAlert: (msg: string, durationMs?: number) => void;
  // Advisory-only evidence (looking-away, angle-change) for the timeline strip —
  // separate from setFlagSnapshots, which is only for counted violations. (v3.5.34)
  addAdvisorySnapshot: (snap: TimelineSnapshot) => void;

  // ── Debug panel live data (v3.5.35) — all gated by debugRef so the extra
  // per-tick setState calls only happen while the panel is actually open.
  setAngleBuffer: (buf: boolean[]) => void;
  setDebugFlagInputs: (v: DebugFlagInputs) => void;
  // Health signals — NOT gated by debugRef, since these only fire on the rare
  // real state transitions the frozen-feed detector already computes.
  setRoomStale: (v: boolean) => void;
  setLastFramesDecoded: (v: number | null) => void;
}

// ── AI detection ────────────────────────────────────────────────────────────
// Loads COCO-SSD + face-api once, then runs the 1 Hz exam/face-check loop and the
// fast 360°-scan loop. Extracted verbatim from PrimaryView (v3.5.30) — this is the
// core proctoring detection logic tuned over many iterations (multi-person
// sensitivity, looking-away face-loss fallback, facing-the-phone guidance, the
// self-throttling busy-guard, etc.). All refs are owned by the caller (PrimaryView)
// and passed in by reference, so behaviour is identical to the inline version.
export function useDetectionLoop(p: DetectionLoopParams): void {
  // iTest looking-away state (v3.5.45). Hook-internal; reset whenever the
  // primary leaves the exam so each exam calibrates afresh (iTest calibrates at
  // engine start). yaw/pitch buffers feed the rolling-median baseline.
  const faceMissingRef = useRef({ primary: false, secondary: false });
  const laRef = useRef({
    calibStart: 0, calibN: 0, calibrated: false,
    bufYaw: [] as { v: number; ts: number }[], bufPitch: [] as { v: number; ts: number }[],
    yawBase: 0, pitchBase: 0, hit: 0, clear: 0,
    // Direction the head was last drifting toward (even below the alarm delta),
    // so a turn that ends with the face LOST still has a direction. (v3.5.47)
    leanDir: null as LookAwayDirection | null, leanTs: 0,
  });
  // MoveNet head-turn freshness (iTest headFacingTs / headAwayTs / headAwayDir).
  const poseRef = useRef({ model: null as any, lastRun: 0, facingTs: 0, awayTs: 0, awayDir: null as 'left' | 'right' | null });
  // Primary-camera sustain streaks for phone / extra-device (iTest SUSTAIN).
  const objStreakRef = useRef({ mobile: 0, device: 0 });
  useEffect(() => {
    if (!p.webrtcActiveState) return;
    let cancelled = false;
    p.setAiLoadError(false);

    // Model downloads (COCO-SSD + face-api, ~8-10 MB) previously had no timeout —
    // a hung/slow network left the candidate on an endless "Setting up
    // proctoring…" spinner forever with only a console.error if it eventually
    // failed. Surface it after 30s instead. (v3.5.29)
    const loadTimeoutId = setTimeout(() => {
      if (!cancelled) p.setAiLoadError(true);
    }, 30000);

    (async () => {
      try {
        const tf       = await import('@tensorflow/tfjs');
        await tf.ready();
        const cocoSsd  = await import('@tensorflow-models/coco-ssd');
        // Load weights from our own server — no Google CDN dependency
        const model    = await cocoSsd.load({
          base: 'lite_mobilenet_v2',
          modelUrl: `${window.location.origin}${import.meta.env.BASE_URL}models/ssd/model.json`,
        });

        // Load face-api (TinyFaceDetector + 68-landmark tiny model) for
        // angle-check and looking-away detection. Self-hosted, ~270 KB total.
        const faceapi  = await import('@vladmandic/face-api');
        // BASE_URL = '/360poc/' in production builds, '/' in dev (v3.5.45 — dev
        // previously requested /360poc/models/* and got index.html back).
        const faBase   = `${window.location.origin}${import.meta.env.BASE_URL}models/face_api`;
        await faceapi.nets.tinyFaceDetector.loadFromUri(faBase);
        await faceapi.nets.faceLandmark68TinyNet.loadFromUri(faBase);
        p.faceApiRef.current = faceapi;

        // MoveNet SinglePose Lightning (iTest's head-turn corroboration for
        // looking-away). Optional, like in iTest: if it fails to load,
        // looking-away still runs on face landmarks alone.
        try {
          poseRef.current.model = await tf.loadGraphModel(`${window.location.origin}${import.meta.env.BASE_URL}models/movenet/model.json`);
        } catch (e) {
          console.warn('[ai] MoveNet unavailable — looking-away uses face landmarks only', e);
          poseRef.current.model = null;
        }

        clearTimeout(loadTimeoutId);
        if (cancelled) return;
        p.setAiReady(true);

        const countInPreds = (preds: DetectedObject[], cls: string, minScore = 0.35) =>
          preds.filter(pr => pr.class === cls && pr.score >= minScore).length;

        const scanScoreFor = (cls: string) => SCAN_THREAT_MIN_SCORE[cls] ?? SCAN_THREAT_DEFAULT_SCORE;

        // combinedCount overrides the per-class count (use when reporting combined screen totals).
        const addScanThreat = (cls: string, src: 'primary' | 'secondary', preds: DetectedObject[], combinedCount?: number) => {
          const minScore = scanScoreFor(cls);
          const matches  = preds.filter(pr => pr.class === cls && pr.score >= minScore);
          if (matches.length === 0) return;
          const best  = matches.reduce((a, b) => (b.score > a.score ? b : a));
          const video = src === 'primary' ? p.localVideoRef.current : p.remoteVideoRef.current;
          const frame = video ? captureVideoFrame(video) : null;
          p.scanDetectionsRef.current.push({ label: cls, confidence: best.score, source: src, frame, count: combinedCount ?? matches.length });
        };

        const emitExamFlag = (
          flagType: ExamFlagType,
          source: 'primary' | 'secondary',
          now: number,
          video?: HTMLVideoElement | null,
          preds?: DetectedObject[],
        ) => {
          const sid = p.sessionIdRef.current;
          if (!sid) return;
          const key = `ef-${flagType}-${source}`;
          if (now - (p.lastFlagRef.current[key] ?? 0) < DETECT_FLAG_COOLDOWN_MS) return;
          p.lastFlagRef.current[key] = now;
          // Immediate candidate-facing alert — don't wait for the server ACK so the
          // exam banner + event log react the instant the violation is detected.
          const alertMsg = FLAG_ALERT_MESSAGE[flagType]?.(source);
          if (alertMsg) p.showAlert(alertMsg);
          if (video) {
            const frame = captureVideoFrameWithBoxes(video, preds ?? [], p.debugRef.current);
            if (frame) {
              p.setFlagSnapshots(prev => {
                const snaps = prev[flagType] ?? [];
                return { ...prev, [flagType]: [...snaps, { ts: now, frame, source }].slice(-8) };
              });
            }
          }
          p.socketRef.current?.emit(SocketEvents.EXAM_FLAG, {
            sessionId: sid,
            flagType,
            source,
            threshold: p.flagThresholdsRef.current[flagType],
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
            const streak = (p.flagClearRef.current[key] ?? 0) + 1;
            p.flagClearRef.current[key] = streak;
            if (streak >= FLAG_CLEAR_RESET_TICKS) {
              delete p.lastFlagRef.current[key]; // debounce reset — next occurrence is fresh
            }
          } else {
            p.flagClearRef.current[key] = 0;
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
        // Reusable tiny canvas for the scene-diversity signature (v3.5.40) —
        // lives in the effect closure so it's recreated with the models.
        let sceneCanvas: HTMLCanvasElement | null = null;

        const runScanDetection = async () => {
          const tick = ++p.scanTickRef.current; // fast-loop tick counter for this scan (v3.5.40)
          const scanDet: Partial<Record<'primary' | 'secondary', DetectedObject[]>> = {};
          for (const [src, video, canvas] of [
            ['primary',   p.localVideoRef.current,  p.localCanvasRef.current],
            ['secondary', p.remoteVideoRef.current, p.remoteCanvasRef.current],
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
            p.scanPrimaryFramesRef.current++;
            const personPresent = countInPreds(primaryPreds, 'person', SCAN_PERSON_PRESENCE_SCORE) >= 1;
            if (personPresent) {
              p.scanPrimaryPersonFramesRef.current++;
              p.scanAbsentStreakRef.current = 0;
            } else {
              // ── Seat check during the scan (v3.5.31) ────────────────────────
              // The old check only judged presence as a post-scan AVERAGE, so a
              // brief step-out mid-scan (then returning before it ended) went
              // unnoticed. This catches it live: N consecutive absent samples
              // (~3s at the fast scan cadence) records the issue immediately,
              // with a frame captured at the moment it happened (not at scan
              // end, by which point the candidate may already be back).
              p.scanAbsentStreakRef.current++;
              if (p.scanAbsentStreakRef.current >= SCAN_ABSENT_STREAK_SAMPLES && !p.scanLeftSeatRef.current) {
                p.scanLeftSeatRef.current = true;
                p.scanLeftSeatFrameRef.current = p.localVideoRef.current ? captureVideoFrame(p.localVideoRef.current) : null;
              }
            }
            // Removed: addScanThreat('person', ...) — don't flag person threats during scan.
            // Removed: screen threats on primary — primary is facing the candidate, not room scan.
          }

          // SECONDARY camera (phone rear cam scanning the room) — two-layer screens.
          // During scan: only screen threats count. No person or phone threats — the scanner
          // sweeps across themselves, mirrors, photos, etc. The exam-phase multi-face check
          // (with de-dup + persistence) is the real safeguard. (v3.5.27)
          // ── Scene-diversity sampling (v3.5.40) ──────────────────────────────
          // Tiny grayscale signature of the room feed each tick; a frame that
          // differs from EVERY kept keyframe becomes a new keyframe. Judged at
          // aggregation: too few distinct scenes ⇒ the pan never really showed
          // the room (ceiling sweep / in-place spin at one wall) even if the
          // motion + IMU gates passed. Runs regardless of detection success so
          // a blank-but-moving feed is still measured.
          const roomVideo = p.remoteVideoRef.current;
          if (roomVideo && roomVideo.readyState >= 2 && roomVideo.videoWidth > 0) {
            sceneCanvas ??= document.createElement('canvas');
            const sig = frameSignature(roomVideo, sceneCanvas, SCAN_SCENE_GRID_W, SCAN_SCENE_GRID_H);
            if (sig) {
              const kfs = p.scanSceneKeyframesRef.current;
              let minD = Infinity;
              for (const k of kfs) { const d = signatureDistance(k, sig); if (d < minD) minD = d; }
              if (kfs.length === 0 || minD > SCAN_SCENE_KEYFRAME_DIST) kfs.push(sig);
            }
          }

          const secondaryPreds = scanDet['secondary'];
          if (secondaryPreds) {
            // Removed: addScanThreat('cell phone', ...) — don't flag phones during scan.
            // Removed: addScanThreat('person', ...) — reflections, mirrors, candidate's arm, etc.

            // ── Laptop-visibility requirement (v3.5.40, REQ S-2) ──────────────
            // The room scan must show the exam machine at least once. Lenient
            // floor — this is a REQUIRED check, so err toward the candidate.
            const screensLenient = countInPreds(secondaryPreds, 'laptop', SCAN_LAPTOP_SEEN_MIN_SCORE)
                                 + countInPreds(secondaryPreds, 'tv', SCAN_LAPTOP_SEEN_MIN_SCORE)
                                 + countInPreds(secondaryPreds, 'monitor', SCAN_LAPTOP_SEEN_MIN_SCORE);
            if (screensLenient >= 1) p.scanLaptopFramesRef.current++;

            // Screen detection: Layer 1 (simultaneous distinct screens) + Layer 2 (positions).
            // Use distinct de-duped count (merges laptop+tv+monitor boxes) so one screen
            // labeled as both "laptop" and "tv" counts as one, not two. (v3.5.27)
            const distinctScreens = distinctScreenCount(secondaryPreds, MULTI_FACE_MIN_SCORE); // reuse the higher 0.65 threshold

            // Layer 2: heading-tagged sightings (runs every frame, no threshold guard).
            // Each frame a screen is visible, record the phone's current pan heading.
            // Aggregation clusters these by angle so a single dwelled-on screen forms
            // one cluster, two separated screens form two. (v3.5.23, hardened v3.5.27)
            const sw = p.scanScreenWindowRef.current;
            if (distinctScreens > 0) {
              sw.peakSimul = Math.max(sw.peakSimul, distinctScreens);
              if (distinctScreens >= 2) sw.peakFrames++;
              const h = p.scanHeadingRef.current;
              if (h !== null) sw.sightings.push(h);
              // Capture the best-scoring screen for evidence
              const screenClasses = ['laptop', 'tv', 'monitor'] as const;
              const topPred = screenClasses
                .flatMap(cls => secondaryPreds.filter(pr => pr.class === cls && pr.score >= MULTI_FACE_MIN_SCORE))
                .reduce<DetectedObject | null>((a, b) => (b.score > (a?.score ?? 0) ? b : a), null);
              if (topPred && topPred.score > sw.bestScore && p.remoteVideoRef.current) {
                sw.bestScore = topPred.score;
                sw.bestFrame = captureVideoFrame(p.remoteVideoRef.current);
              }
            }

            // Layer 1: simultaneous-screen threat (distinct count > 1 in one frame).
            // Only persist if ≥2 frames show multiple screens simultaneously.
            if (distinctScreens >= 2) {
              // Report as "laptop" (most common); exact class doesn't matter — it's "multiple screens detected".
              addScanThreat('laptop', 'secondary', secondaryPreds, distinctScreens);
            }

            // ── Layer 3: screen object tracker (v3.5.40) ──────────────────────
            // Cross-frame identity via bbox overlap + heading proximity. Fixes
            // the sensor-less blind spot: a second laptop appearing LATER in
            // the pan (never simultaneous with the first) previously merged
            // silently into "the laptop". Uses the same strict floor as Layer 1
            // so tracker counts and Layer-1 counts describe the same objects.
            const trackDets = distinctObjectBoxes(secondaryPreds, ['laptop', 'tv', 'monitor'], MULTI_FACE_MIN_SCORE);
            if (trackDets.length > 0) {
              const needFrame = updateScreenTracks(
                p.scanScreenTracksRef.current,
                trackDets,
                p.scanHeadingRef.current,
                tick,
                p.scanLastAnyScreenTickRef.current,
                {
                  iouSame: SCREEN_TRACK_IOU,
                  iouMaxGapTicks: SCREEN_TRACK_IOU_MAX_GAP,
                  headingSameDeg: SCREEN_TRACK_HEADING_DEG,
                  headingNewDeg: SCREEN_TRACK_NEW_HEADING_DEG,
                  gapTicks: SCREEN_TRACK_GAP_TICKS,
                },
              );
              p.scanLastAnyScreenTickRef.current = tick;
              // Per-track evidence frame (new track, or confidence improved).
              if (needFrame.length > 0 && p.remoteVideoRef.current) {
                const frame = captureVideoFrame(p.remoteVideoRef.current);
                if (frame) for (const t of needFrame) t.bestFrame = frame;
              }
            }
          }
        };

        const runDetectTick = async () => {
          const curState = p.stateRef.current;
          if (curState !== 'exam' && laRef.current.calibStart) {
            // Fresh calibration + baseline for every exam (iTest calibrates at start).
            laRef.current = { calibStart: 0, calibN: 0, calibrated: false, bufYaw: [], bufPitch: [], yawBase: 0, pitchBase: 0, hit: 0, clear: 0, leanDir: null, leanTs: 0 };
            objStreakRef.current = { mobile: 0, device: 0 };
          }
          const sid      = p.sessionIdRef.current;
          const now      = Date.now();

          // The 360° scan is owned by the dedicated fast loop (scanDetectRef) so it
          // can sample densely; skip the 1 Hz body here to avoid double-counting and
          // contending for the detector.
          if (curState === 'scanning') return;

          // ── Frozen room-feed detection (v3.5.31) ────────────────────────────
          // WebRTC can keep reporting "connected" while the phone's video is
          // actually frozen (OS throttling, radio handover, a half-suspended
          // background tab) — the AI would then keep analysing the same stale
          // frame forever, and a frozen EMPTY frame can even climb "no_face"
          // falsely. The inbound video's framesDecoded counter only advances
          // when a new frame genuinely arrives, so a stuck counter is a
          // reliable staleness signal regardless of what connectionState says.
          if (p.pcRef.current) {
            try {
              const stats = await p.pcRef.current.getStats();
              let framesDecoded: number | null = null;
              stats.forEach((report: any) => {
                if (report.type === 'inbound-rtp' && report.kind === 'video') framesDecoded = report.framesDecoded ?? null;
              });
              if (framesDecoded !== null) {
                const advanced = p.lastFramesDecodedRef.current === null || framesDecoded > p.lastFramesDecodedRef.current;
                p.lastFramesDecodedRef.current = framesDecoded;
                p.setLastFramesDecoded(framesDecoded);
                p.roomStaleStreakRef.current = advanced ? 0 : p.roomStaleStreakRef.current + 1;
                const isStale = p.roomStaleStreakRef.current >= ROOM_STALE_TICKS;
                if (isStale && !p.roomStaleRef.current) {
                  p.roomStaleRef.current = true;
                  p.setRoomStale(true);
                  p.showAlert('🧊 Room camera feed frozen — the room is NOT being monitored', 15000);
                } else if (!isStale && p.roomStaleRef.current) {
                  p.roomStaleRef.current = false;
                  p.setRoomStale(false);
                  p.showAlert('✅ Room camera feed recovered', 4000);
                }
              }
            } catch { /* getStats can fail transiently — try again next tick */ }
          }

          const cameras: Array<['primary' | 'secondary', HTMLVideoElement | null, HTMLCanvasElement | null]> = [
            ['primary',   p.localVideoRef.current,  p.localCanvasRef.current],
            ['secondary', p.remoteVideoRef.current, p.remoteCanvasRef.current],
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
          if (p.debugRef.current && p.faceApiRef.current) {
            const fa   = p.faceApiRef.current;
            const opts = new fa.TinyFaceDetectorOptions({ scoreThreshold: 0.4 });
            try {
              const [pr, sr] = await Promise.all([
                p.localVideoRef.current  ? fa.detectSingleFace(p.localVideoRef.current,  opts).withFaceLandmarks(true) : Promise.resolve(null),
                p.remoteVideoRef.current ? fa.detectSingleFace(p.remoteVideoRef.current, opts).withFaceLandmarks(true) : Promise.resolve(null),
              ]);
              const pPose = readFacePose(pr);
              const sPose = readFacePose(sr);
              const pYaw = pPose ? pPose.yaw : null;
              const sYaw = sPose ? sPose.yaw : null;
              const diff = (pYaw !== null && sYaw !== null) ? Math.abs(sYaw - pYaw) : null;
              // Live "facing the phone" verdict — same logic as Step 3.5.
              const facing = !!sPose && sPose.frontal && !(pPose && pPose.frontal) &&
                             (sPose.eyeRatio - (pPose ? pPose.eyeRatio : 0)) > FRONTAL_RATIO_MARGIN;
              p.setDebugVals({
                pYaw, sYaw, diff, facing,
                pEyeR: pPose ? pPose.eyeRatio : null,
                sEyeR: sPose ? sPose.eyeRatio : null,
                pFrontal: pPose ? pPose.frontal : null,
                sFrontal: sPose ? sPose.frontal : null,
                pPitch: pPose ? pPose.pitch : null,
                pitchBase: p.pitchBaselineRef.current,
              });
            } catch { /* ignore single-frame error */ }
          }

          // (360° scan detection now lives in runScanDetection, driven by the
          //  dedicated fast loop below — the 1 Hz loop returns early when scanning.)

          // ── Step 3: FACE CHECK phase — BOTH cameras must confirm 1 face ────
          // Also runs during exam to keep the angle-check verdict current.
          if (curState === 'front_cam' || curState === 'ready' || curState === 'exam') {
            const primaryFaces   = countInPreds(detections['primary'] ?? [], 'person', 0.55);
            // Room camera: same sensitive floor + looser de-dup as the exam multi-person
            // check, so the pre-exam "multiple people" warning catches a 2nd person the
            // raw 0.55 count was missing on the compressed phone feed. De-dup keeps a
            // single candidate (double-boxed by COCO) from falsely reading as 2.
            const secondaryFaces = distinctPersonCount(
              detections['secondary'] ?? [],
              MULTI_FACE_MIN_SCORE_SEC, PERSON_MERGE_IOU_SEC, PERSON_MERGE_CONTAIN_SEC,
            );
            p.setFaceCount(secondaryFaces);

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
            if (p.faceApiRef.current && p.localVideoRef.current && p.remoteVideoRef.current &&
                now - p.lastAngleCheckRef.current > ANGLE_SAMPLE_INTERVAL_MS) {
              p.lastAngleCheckRef.current = now;
              const fa   = p.faceApiRef.current;
              const opts = new fa.TinyFaceDetectorOptions({ scoreThreshold: 0.4 });
              try {
                const [priRes, secRes] = await Promise.all([
                  fa.detectSingleFace(p.localVideoRef.current,  opts).withFaceLandmarks(true),
                  fa.detectSingleFace(p.remoteVideoRef.current, opts).withFaceLandmarks(true),
                ]);
                p.lastPPoseRef.current   = readFacePose(priRes);
                p.lastSPoseRef.current   = readFacePose(secRes);
                p.lastYawTimeRef.current = now;
                poseSampled = true;

                // Calibrate the forward-pitch baseline (v3.5.24, mandatory v3.5.42):
                // whenever the candidate is clearly looking straight at the laptop
                // (frontal + near-zero yaw), EMA their natural eye-line-to-nose-tip
                // pitch (roll-corrected, inter-ocular-normalized — see readFacePose).
                // Runs during face-check AND the exam (v3.5.28) so it tracks the real
                // seated posture. v3.5.42: the up/down looking-away verdicts are now
                // DISABLED until this baseline exists (no hardcoded default), so this
                // capture gate was widened (|yaw| < 0.15, was 0.12) to make sure it
                // fires early in every session — a laptop camera looks UP at the face
                // from below, so only a per-person measured baseline is meaningful.
                const pp = p.lastPPoseRef.current;
                if (pp && (curState === 'front_cam' || curState === 'ready' || curState === 'exam') &&
                    pp.frontal && Math.abs(pp.yaw) < 0.15) {
                  p.pitchBaselineRef.current = p.pitchBaselineRef.current === null
                    ? pp.pitch
                    : p.pitchBaselineRef.current * 0.8 + pp.pitch * 0.2;
                }
              } catch {
                poseError = true;
              }
            }

            if (bothOneFace) {
              // Clamp at the requirement so the UI never shows a runaway "31/3" while
              // the angle check is still settling — the gate only needs >= FACE_STREAK_REQ.
              p.faceStreakRef.current = Math.min(p.faceStreakRef.current + 1, FACE_STREAK_REQ);
              p.setFaceStreak(p.faceStreakRef.current);
              p.setExamEnabled(true);
              if (p.angleConfirmStartRef.current === 0) p.angleConfirmStartRef.current = now;

              // ── Camera-angle separation sample (v3.5.11 / v3.5.21) ──────────
              // "Different angle" when the two yaws differ enough OR exactly one
              // camera is frontal while the other is a profile — a frontal view and a
              // profile view ARE two different angles by definition. That second test
              // is what the old |Δyaw| missed: a profile's yaw collapses to ≈0, so a
              // frontal laptop + a profile phone looked like the SAME angle (the bug
              // behind "Phone may be at the same angle" firing on a clearly-separated
              // setup).
              if (poseSampled) {
                const pPose = p.lastPPoseRef.current;
                const sPose = p.lastSPoseRef.current;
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

                // Mid-exam the verdict stays as it was at Take Exam unless the
                // phone reported a physical move (SESSION_PHONE_MOVED opens the window).
                const angleFrozen = curState === 'exam' && now > p.angleRecheckUntilRef.current;
                if (sample !== null && !angleFrozen) {
                  const buf = p.angleSamplesRef.current;
                  // Fast recovery: if verdict was "same angle" and we now see a
                  // "different" sample, the user has repositioned the phone. Clear
                  // the stale buffer immediately so the new position is re-evaluated
                  // from scratch — without this, old "false" votes can delay the
                  // green light by up to ANGLE_SAMPLE_WINDOW × ANGLE_SAMPLE_INTERVAL_MS.
                  // Also snap angleOk → null so the blocking warning disappears at once
                  // rather than persisting through the re-check window.
                  if (sample === true && p.angleOkRef.current === false) {
                    buf.length = 0;
                    p.angleOkRef.current = null;
                    p.setAngleOk(null);
                    p.setAngleVerified(false); // fresh buffer — not verified again until it re-fills
                    p.angleConfirmStartRef.current = now; // restart timeout clock
                  }
                  buf.push(sample);
                  if (buf.length > ANGLE_SAMPLE_WINDOW) buf.shift();
                  if (p.debugRef.current) p.setAngleBuffer([...buf]);

                  if (buf.length >= ANGLE_MIN_SAMPLES) {
                    const diffCount = buf.filter(Boolean).length;
                    const verdict   = diffCount * 2 >= buf.length; // majority "different" → pass
                    // angleVerified tracks whether the CURRENT angleOk===true came
                    // from a real vote (vs the poseError/timeout fallbacks). It must
                    // therefore mirror the verdict, not be hardcoded true — a false
                    // verdict that later gets a fallback-true must NOT read as
                    // "verified". (v3.5.38 — was unconditionally true, a latent bug.)
                    if (verdict) {
                      // Good angle (re)confirmed — clears any give-up latch.
                      p.angleGaveUpRef.current = false;
                      p.angleOkRef.current = true;
                      p.setAngleOk(true);
                      p.setAngleVerified(true);
                    } else if (!p.angleGaveUpRef.current) {
                      // Still a "same angle" block — unless we've already given up
                      // (same-angle timeout below), in which case leave the
                      // proceed-able state alone rather than re-blocking.
                      p.angleOkRef.current = false;
                      p.setAngleOk(false);
                      p.setAngleVerified(false);
                    }

                    // ── Mid-exam angle-change alert (v3.5.31, fixed v3.5.39) ──
                    // The angle check already re-measures continuously through
                    // the whole exam (this block runs regardless of curState);
                    // previously a degraded verdict only showed as a small
                    // "Off-angle" label. Surface a real change the same way as
                    // every other violation — banner + event log — once per
                    // change, not every tick while it stays bad.
                    //
                    // v3.5.39 — compare against a DEDICATED lastAlertedAngleOkRef,
                    // not angleOkRef itself. angleOkRef gets nulled out between
                    // verdicts (fast-recovery reset above, and SESSION_PHONE_MOVED
                    // on the primary socket) while the buffer refills — so by the
                    // time a real "OK" verdict came back in, the OLD comparison
                    // read null instead of false, the recovery branch's
                    // `=== false` check silently failed, and "✅ Camera angle OK"
                    // never fired. The stale "📐 angle changed" message then
                    // appeared permanently stuck in the event log even though the
                    // angle had genuinely been fixed.
                    if (curState === 'exam' && verdict !== p.lastAlertedAngleOkRef.current) {
                      if (verdict === false) {
                        p.showAlert('📐 Phone camera angle changed — place the phone back to the side, at a different angle from the laptop', 12000);
                        // Advisory evidence for the timeline (v3.5.34) — only on the
                        // degrade, not the recovery (nothing to show evidence of there).
                        const angFrame = p.localVideoRef.current ? captureVideoFrame(p.localVideoRef.current) : null;
                        if (angFrame) {
                          p.addAdvisorySnapshot({
                            ts: now, frame: angFrame, source: 'primary', kind: 'advisory',
                            label: ADVISORY_CONFIG.angle_warning.label, icon: ADVISORY_CONFIG.angle_warning.icon,
                          });
                        }
                      } else if (p.lastAlertedAngleOkRef.current === false) {
                        p.showAlert('✅ Camera angle OK', 4000);
                      }
                      p.lastAlertedAngleOkRef.current = verdict;
                    }
                  }
                }
              } else if (poseError && p.angleOkRef.current === null) {
                // Detector error — don't block on it (but mark unverified: we
                // never actually measured the angle here).
                p.angleOkRef.current = true; p.setAngleOk(true); p.setAngleVerified(false);
              }

              // Timeout fallback: if faces are confirmed but the angle couldn't be
              // judged within the window (e.g. face-api can't land-mark either camera),
              // stop blocking so the candidate is never stuck. Only applies during the
              // initial face-check phases — not during the exam where a null verdict
              // means a fresh re-check is underway (not a stuck state).
              if (p.angleOkRef.current === null &&
                  curState !== 'exam' &&
                  now - p.angleConfirmStartRef.current > ANGLE_CONFIRM_TIMEOUT_MS) {
                p.angleOkRef.current = true;
                p.setAngleOk(true);
                p.setAngleVerified(false); // never measured — unverified
              }

              // Same-angle timeout (v3.5.38): a CONFIRMED "same angle" verdict
              // blocks intentionally, but never forever. After ANGLE_SAME_TIMEOUT_MS
              // of continuous blocking during face-check, give up hard-blocking and
              // let the candidate proceed as UNVERIFIED (examiner eyeballs the
              // placement) — the same escape hatch as the null timeout above. The
              // latch stops the next tick's "same angle" verdict from re-blocking;
              // it clears on reposition (a "different" verdict) or face loss. NOT
              // during the exam, where a bad angle should keep alerting.
              if (p.angleOkRef.current === false && !p.angleGaveUpRef.current &&
                  curState !== 'exam' &&
                  now - p.angleConfirmStartRef.current > ANGLE_SAME_TIMEOUT_MS) {
                p.angleGaveUpRef.current = true;
                p.angleOkRef.current = true;
                p.setAngleOk(true);
                p.setAngleVerified(false);
              }

              // Transition to ready once identity is confirmed AND the cameras are at
              // genuinely different angles (verdict === true). null = not yet judged →
              // hold in front_cam (the timeout above guarantees we don't hang).
              if (p.faceStreakRef.current >= FACE_STREAK_REQ &&
                  p.angleOkRef.current === true &&
                  curState === 'front_cam') {
                p.setState('ready');
              }

              // Reverse transition: if the angle later degrades to "same angle"
              // while sitting on the ready page (e.g. the phone is moved back in
              // line with the laptop), drop back to face-check so the blocking
              // warning re-appears and the "Proceed" button is withdrawn. Without
              // this, angleOk flips to false internally but the ready UI keeps
              // showing "All checks passed". (null = recovery in progress → keep
              // ready; only a confirmed false verdict demotes.)
              if (curState === 'ready' && p.angleOkRef.current === false) {
                p.setState('front_cam');
              }
            } else {
              // During exam, face loss is handled by flag emissions (Step 4) — don't
              // reset the streak counters or drop state back to face-check.
              if (curState !== 'exam') {
                p.faceStreakRef.current = 0;
                p.setFaceStreak(0);
                p.setExamEnabled(false);
                p.angleSamplesRef.current = [];
                p.angleConfirmStartRef.current = 0;
                p.angleGaveUpRef.current = false; // fresh start when faces return
                // Reset verdict to null so the blocking warning doesn't linger while
                // the candidate is repositioning — a fresh check runs when faces return.
                p.angleOkRef.current = null;
                p.setAngleOk(null);
                p.setAngleVerified(false);
              }
              // If Take Exam was enabled and face is now lost, go back to face-check
              if (curState === 'ready') p.setState('front_cam');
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
              p.secFacingSinceRef.current = 0;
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
              if (p.lastYawTimeRef.current !== 0 && now - p.lastYawTimeRef.current < 2000) {
                const pPose = p.lastPPoseRef.current; // laptop
                const sPose = p.lastSPoseRef.current; // phone
                const phoneEyeR  = sPose ? sPose.eyeRatio : 0;
                const laptopEyeR = pPose ? pPose.eyeRatio : 0;
                // v3.5.46: only a DIRECT look at the phone counts. A partial turn
                // toward it stays 'ok' here and is judged by looking-away instead.
                const facingNow =
                  !!sPose &&
                  sPose.eyeRatio >= DIRECT_EYE_RATIO &&            // phone sees the face square-on…
                  Math.abs(sPose.yaw) <= DIRECT_MAX_YAW &&         // …nose centred, not turned
                  // v3.5.49: no absolute test on the laptop — the phone's camera is
                  // off to one side, so a look at the phone still leaves a 3/4 face
                  // on the laptop. The RELATIVE test below decides: the phone must
                  // see the face clearly more head-on than the laptop does.
                  (phoneEyeR - laptopEyeR) > DIRECT_RATIO_MARGIN;  // phone clearly more frontal
                if (facingNow) {
                  if (p.secFacingSinceRef.current === 0) p.secFacingSinceRef.current = now;
                } else {
                  p.secFacingSinceRef.current = 0; // looking at laptop / away = good
                }
              } else {
                p.secFacingSinceRef.current = 0; // stale — no recent pose, can't conclude
              }
              // Verdict from the sustained timer (persists between throttled samples).
              hint = (p.secFacingSinceRef.current !== 0 &&
                      now - p.secFacingSinceRef.current >= DIRECT_GAZE_MS)
                ? 'facing_phone' : 'ok';
            }

            // Expose facing-phone so the exam monitor can suppress a "no_face" flag on
            // the laptop while the candidate is (knowingly) turned toward the phone —
            // it's guidance, not a violation, so it must not count toward termination.
            p.facingPhoneRef.current = (hint === 'facing_phone');

            const angleWarnNow  = p.angleOkRef.current === false;
            const examActiveNow = curState === 'exam';
            p.setFacingPhone(hint === 'facing_phone' && examActiveNow);
            // Face not visible on either camera → error on BOTH devices (≈2 s absent).
            const nf = p.noFaceStreakRef.current;
            const missing = {
              primary:   examActiveNow && (nf['primary']   ?? 0) >= FACE_MISSING_TICKS,
              secondary: examActiveNow && (nf['secondary'] ?? 0) >= FACE_MISSING_TICKS,
            };
            const fm = faceMissingRef.current;
            const missingChanged = missing.primary !== fm.primary || missing.secondary !== fm.secondary;
            if (missingChanged) { faceMissingRef.current = missing; p.setFaceMissing(missing); }
            if (hint !== p.lastSecHintRef.current || angleWarnNow !== p.lastSecAngleWarnRef.current ||
                examActiveNow !== p.lastSecExamActiveRef.current || missingChanged) {
              p.lastSecHintRef.current       = hint;
              p.lastSecAngleWarnRef.current  = angleWarnNow;
              p.lastSecExamActiveRef.current = examActiveNow;
              p.socketRef.current?.emit(SocketEvents.SESSION_FACE_ALERT, {
                sessionId: sid, faceCount: secCount, hint, angleWarn: angleWarnNow, examActive: examActiveNow,
                primaryNoFace: missing.primary, secondaryNoFace: missing.secondary,
              } as FaceAlertPayload);
            }
          }

          // ── Step 4: EXAM monitoring — all 4 flags on BOTH cameras ──────────
          // Only counts after Take Exam is clicked (curState === 'exam')
          if (curState === 'exam' && sid) {
            // Live per-camera inputs for the debug panel (v3.5.35) — filled in
            // below as each camera is processed, published once after the loop.
            const zeroFlagCam = { personCount: 0, distinctPeople: 0, phones: 0, devices: 0, noFaceStreak: 0, multiFaceStreak: 0 };
            const flagInputs: DebugFlagInputs = { primary: { ...zeroFlagCam }, secondary: { ...zeroFlagCam } };

            for (const src of ['primary', 'secondary'] as const) {
              // A frozen room feed must never manufacture a violation (e.g. a
              // stale empty frame climbing "no_face") — skip this camera
              // entirely until fresh frames resume. (v3.5.31)
              if (src === 'secondary' && p.roomStaleRef.current) continue;
              const preds = detections[src];
              if (!preds) continue;

              // Body presence (COCO person). This is the SECONDARY camera's whole job
              // (watch the room/presence); on the PRIMARY it also stands in for "is the
              // candidate even there". Kept at 0.55 for presence — a present person
              // clears it easily; the sustain streak below absorbs single-frame dips.
              const isPri = src === 'primary';
              const personCount = countInPreds(preds, 'person', ITEST_PERSON_SCORE);
              const phones  = countInPreds(preds, 'cell phone', ITEST_PHONE_SCORE);
              // Devices: PRIMARY uses iTest's DEVICE_SCORE (0.35). The room camera
              // keeps ≥0.50 — its wide, compressed view of the candidate's own PC
              // and ambient rectangles needs the stricter bar (v3.5.45).
              const devScore = isPri ? ITEST_DEVICE_SCORE : 0.5;
              const devices = countInPreds(preds, 'laptop', devScore)
                            + countInPreds(preds, 'tv', devScore)
                            + countInPreds(preds, 'monitor', devScore);
              const examVid  = src === 'primary' ? p.localVideoRef.current : p.remoteVideoRef.current;

              // ── No-Face / person-absent (SUSTAINED + FACE FALLBACK) ──────────
              // Only a person GONE for NO_FACE_SUSTAIN_TICKS in a row counts — this
              // kills the old false climb where one COCO confidence dip (on a lossy
              // phone stream) fired "no face" while the candidate was plainly visible
              // (the team saw No-Face climb with a green face box on screen). The
              // PRIMARY is additionally suppressed while the candidate is knowingly
              // turned toward the phone (legitimate, covered by separate guidance).
              //
              // v3.5.33 — face-api presence fallback. COCO-SSD misses a clearly-
              // present but BACKLIT candidate (a dark silhouette against a bright
              // window drops its "person" confidence below 0.55 for several
              // seconds → false no_face). The face detector fails differently — it
              // keys on facial features, not body silhouette — so if it landed a
              // face on THIS camera within the last ~2 s (from the pose sample
              // taken every ~1 s in the face-check block above, no extra
              // inference), treat the candidate as present and suppress no_face.
              const poseFresh = p.lastYawTimeRef.current !== 0 && now - p.lastYawTimeRef.current < 2000;
              const faceSeen  = poseFresh && (src === 'primary' ? p.lastPPoseRef.current : p.lastSPoseRef.current) !== null;
              const noFaceRaw = personCount === 0 && !faceSeen && !(src === 'primary' && p.facingPhoneRef.current);
              const nfStreak  = noFaceRaw ? (p.noFaceStreakRef.current[src] ?? 0) + 1 : 0;
              p.noFaceStreakRef.current[src] = nfStreak;
              checkFlag('no_face', src, nfStreak >= (isPri ? NO_FACE_SUSTAIN_TICKS : NO_FACE_SUSTAIN_TICKS_SEC), now, examVid, preds);

              // ── Multiple people (DE-DUPLICATED + SUSTAINED) ──────────────────
              // Count DISTINCT people (overlapping/contained COCO boxes for one body
              // are merged) and require a genuine 2nd person to persist several frames
              // before it counts. Fixes the proven false positive where a raised arm
              // or reflection on a single candidate read as "Multiple People".
              const isSecCam = src === 'secondary';
              const distinct = distinctPersonCount(
                preds,
                isSecCam ? MULTI_FACE_MIN_SCORE_SEC : ITEST_PERSON_SCORE, // primary: iTest counts people at PERSON_SCORE
                isSecCam ? PERSON_MERGE_IOU_SEC     : PERSON_MERGE_IOU,
                isSecCam ? PERSON_MERGE_CONTAIN_SEC : PERSON_MERGE_CONTAIN,
              );
              const mfStreak = distinct > 1 ? (p.multiFaceStreakRef.current[src] ?? 0) + 1 : 0;
              p.multiFaceStreakRef.current[src] = mfStreak;
              const mfSustain = isSecCam ? MULTI_FACE_SUSTAIN_TICKS_SEC : MULTI_FACE_SUSTAIN_TICKS;
              checkFlag('multi_face', src, mfStreak >= mfSustain, now, examVid, preds);

              // PRIMARY webcam can't see its own screen → any laptop/TV it sees is an
              // EXTRA device, so flag at ≥1. The room camera legitimately shows the
              // candidate's own PC, so it still needs ≥2 before flagging.
              const deviceHit = devices >= (isPri ? 1 : 2);
              if (isPri) {
                // iTest SUSTAIN: phone 2 reads, extra device 3 reads before counting.
                const os = objStreakRef.current;
                os.mobile = phones > 0 ? os.mobile + 1 : 0;
                os.device = deviceHit  ? os.device + 1 : 0;
                checkFlag('mobile_detected', src, os.mobile >= MOBILE_SUSTAIN_TICKS, now, examVid, preds);
                checkFlag('laptop_detected', src, os.device >= DEVICE_SUSTAIN_TICKS, now, examVid, preds);
              } else {
                checkFlag('mobile_detected', src, phones > 0, now, examVid, preds);
                checkFlag('laptop_detected', src, deviceHit, now, examVid, preds);
              }

              flagInputs[src] = { personCount, distinctPeople: distinct, phones, devices, noFaceStreak: nfStreak, multiFaceStreak: mfStreak };
            }
            if (p.debugRef.current) p.setDebugFlagInputs(flagInputs);

            // ── Looking-away on PRIMARY camera — iTest auto-proctoring method (v3.5.45) ──
            // Ported from the iTest exam engine (examproctor.js faceApiLoop + poseLoop)
            // so looking left/right/up/down is judged exactly as iTest judges it:
            //   • only with exactly ONE person on the laptop camera;
            //   • face-api TinyFaceDetector (inputSize 224, score 0.5) + tiny 68 landmarks
            //     every LA_GAZE_LOOP_MS (1.5 s);
            //   • yaw/pitch from nose tip vs outer eye corners / eyes→mouth span;
            //   • per-candidate ROLLING-MEDIAN baseline over 45 s (self-corrects a bad
            //     start); no verdict until LA_CALIB_MS (3 s) of calibration;
            //   • away = |yaw−base| > 0.20  OR  |pitch−base| > 0.12  OR MoveNet head turned;
            //   • face lost while one person present: away unless MoveNet sees the head
            //     facing the screen (that's posture, not looking away);
            //   • SUSTAIN 3 reads to raise, CLEAR 2 reads to drop.
            // Stays ADVISORY in 360 (banner + proctor signal, never counted) — the flag's
            // behaviour/limits are unchanged; only the model, values and timing are iTest's.
            // Facing-the-paired-phone suppression is kept (360's dual-camera rule).
            const priVideo = p.localVideoRef.current;
            const poseM = poseRef.current;

            // MoveNet head check on its own cadence (iTest POSE_LOOP_MS).
            if (poseM.model && priVideo && priVideo.readyState >= 2 && now - poseM.lastRun >= POSE_LOOP_MS) {
              poseM.lastRun = now;
              try {
                const tf = await import('@tensorflow/tfjs');
                const W = priVideo.videoWidth, H = priVideo.videoHeight;
                if (W > 0 && H > 0) {
                  const out = tf.tidy(() => {
                    const img = tf.image.resizeBilinear(tf.browser.fromPixels(priVideo), [192, 192]);
                    return poseM.model.predict(img.toInt().expandDims(0)) as any;
                  });
                  const data = await out.data() as Float32Array;   // [1,1,17,3] → y, x, score
                  out.dispose();
                  const kp = Array.from({ length: 17 }, (_, i) => ({
                    y: data[i * 3] * H, x: data[i * 3 + 1] * W, score: data[i * 3 + 2],
                  }));
                  const turn = movenetHeadTurn(kp, POSE_KP_SCORE, HEAD_FWD_RATIO, HEAD_AWAY_RATIO);
                  if (turn === 'forward') poseM.facingTs = now;
                  else if (turn) { poseM.awayTs = now; poseM.awayDir = turn; }
                }
              } catch { /* ignore single-frame pose error */ }
            }

            if (p.faceApiRef.current && priVideo &&
                now - (p.lastFlagRef.current['gaze_check'] ?? 0) >= LA_GAZE_LOOP_MS) {
              p.lastFlagRef.current['gaze_check'] = now;
              const la = laRef.current;
              const fa = p.faceApiRef.current;
              const pc = countInPreds(detections['primary'] ?? [], 'person', ITEST_PERSON_SCORE);
              let away = false;
              let dir: LookAwayDirection | null = null;
              let judged = true;   // false = neutral read (no single person / calibrating)

              if (pc !== 1) {
                judged = false;   // gaze is meaningful only with exactly one person (iTest)
              } else {
                try {
                  const opts = new fa.TinyFaceDetectorOptions({ inputSize: LA_INPUT_SIZE, scoreThreshold: LA_DETECT_SCORE });
                  const result = await fa.detectSingleFace(priVideo, opts).withFaceLandmarks(true);
                  const poseFwd    = !!poseM.model && now - poseM.facingTs < POSE_FRESH_MS;
                  const poseTurned = !!poseM.model && now - poseM.awayTs   < POSE_FRESH_MS;
                  if (!result) {
                    // One person but no frontal face: turned away, unless MoveNet sees
                    // the head facing the screen (lean/recline → posture, not a flag).
                    if (poseFwd || !la.calibrated) { away = false; }
                    else {
                      away = true;
                      // Face lost mid-turn (e.g. toward the phone side): use MoveNet,
                      // else the way the head was drifting just before, else the last banner.
                      const lean = now - la.leanTs < LA_LEAN_FRESH_MS ? la.leanDir : null;
                      dir = (poseTurned ? poseM.awayDir : null) ?? lean ?? p.lookingAwayDirRef.current;
                    }
                  } else {
                    const yp = itestFaceYawPitch(result);
                    if (yp) {
                      // Calibration (one-shot, CALIB_MS) + rolling-median baseline.
                      if (!la.calibStart) la.calibStart = now;
                      la.calibN++;
                      if (!la.calibrated && now - la.calibStart >= LA_CALIB_MS && la.calibN >= LA_CALIB_MIN_SAMPLES) la.calibrated = true;
                      la.bufYaw.push({ v: yp.yaw, ts: now }); la.bufPitch.push({ v: yp.pitch, ts: now });
                      while (la.bufYaw.length   && now - la.bufYaw[0].ts   > LA_BASE_WINDOW_MS) la.bufYaw.shift();
                      while (la.bufPitch.length && now - la.bufPitch[0].ts > LA_BASE_WINDOW_MS) la.bufPitch.shift();
                      if (la.bufYaw.length >= LA_BASE_MIN_SAMPLES) {
                        la.yawBase   = median(la.bufYaw.map(s => s.v));
                        la.pitchBase = median(la.bufPitch.map(s => s.v));
                      }
                    }
                    if (!la.calibrated) {
                      judged = false;   // neutral while still calibrating the baseline
                    } else {
                      const yawDev   = yp ? yp.yaw   - la.yawBase   : 0;
                      const pitchDev = yp ? yp.pitch - la.pitchBase : 0;
                      const faceTurned = !!yp && Math.abs(yawDev)   > LA_YAW_DELTA;
                      const faceVert   = !!yp && Math.abs(pitchDev) > LA_PITCH_DELTA;
                      if (yp && Math.abs(yawDev) > LA_LEAN_YAW) {
                        la.leanDir = yawDev > 0 ? 'right' : 'left'; la.leanTs = now;
                      } else if (yp && Math.abs(pitchDev) > LA_PITCH_DELTA / 2) {
                        la.leanDir = pitchDev > 0 ? 'down' : 'up'; la.leanTs = now;
                      }
                      away = faceTurned || faceVert || poseTurned;
                      // Direction, iTest priority: MoveNet turn, then landmark yaw, then
                      // pitch (laptop webcam below eye level: pitch rises looking DOWN).
                      if (away) {
                        dir = poseTurned && poseM.awayDir ? poseM.awayDir
                            : faceTurned ? (yawDev > 0 ? 'right' : 'left')
                            : faceVert   ? (pitchDev > 0 ? 'down' : 'up')
                            : null;
                      }
                    }
                  }
                } catch { judged = false; /* ignore single-frame error */ }
              }

              // Turning toward the paired phone is legitimate in 360 — never "away".
              if (p.facingPhoneRef.current) away = false;

              // Debounce exactly like iTest observe(): SUSTAIN to raise, CLEAR to drop.
              // (A neutral read — calibrating / not exactly one person — counts as clear,
              // as iTest's observe(false) does.)
              if (away) { la.hit++; la.clear = 0; }
              else      { la.clear++; la.hit = 0; }
              void judged;

              if (away && la.hit >= LA_SUSTAIN) {
                // A banner needs a direction; with none known (face lost, no MoveNet
                // turn, no prior direction) hold off rather than invent one.
                const d = dir ?? p.lookingAwayDirRef.current;
                if (d && (!p.lookingAwayActiveRef.current || p.lookingAwayDirRef.current !== d)) {
                  p.lookingAwayActiveRef.current = true;
                  p.lookingAwayDirRef.current = d;
                  p.setLookingAway(true);
                  p.setLookingAwayDir(d);
                  p.socketRef.current?.emit(SocketEvents.SESSION_LOOKING_AWAY, {
                    sessionId: sid, active: true, direction: d,
                  } as LookingAwayPayload);
                  // Advisory evidence for the timeline — never a counted violation.
                  const laFrame = captureVideoFrameWithBoxes(priVideo, detections['primary'] ?? [], p.debugRef.current);
                  if (laFrame) {
                    p.addAdvisorySnapshot({
                      ts: now, frame: laFrame, source: 'primary', kind: 'advisory',
                      label: `${FLAG_CONFIG.looking_away.label} (${d.toUpperCase()})`,
                      icon: FLAG_CONFIG.looking_away.icon,
                    });
                  }
                }
                // NOTE: deliberately NO checkFlag — looking-away stays advisory in 360.
              } else if (!away && la.clear >= LA_CLEAR && p.lookingAwayActiveRef.current) {
                p.lookingAwayActiveRef.current = false;
                p.lookingAwayDirRef.current = null;
                p.setLookingAway(false);
                p.setLookingAwayDir(null);
                p.socketRef.current?.emit(SocketEvents.SESSION_LOOKING_AWAY, {
                  sessionId: sid, active: false,
                } as LookingAwayPayload);
              }
              p.lookingAwayStreakRef.current = la.hit;
            }
          }
        };
        // Self-throttling 1 Hz loop: if a tick's inference (COCO + face-api awaits)
        // runs long, skip the next tick instead of overlapping. Overlapping ticks
        // raced the shared pose/streak refs and could leak tensors. Mirrors the scan
        // loop's busy-guard. (v3.5.28)
        const intervalId = setInterval(() => {
          if (p.detectBusyRef.current) return;
          p.detectBusyRef.current = true;
          runDetectTick().finally(() => { p.detectBusyRef.current = false; });
        }, DETECT_TICK_MS);   // 700 ms — iTest OBJ_LOOP_MS (scanning is handled below)

        p.detectionRef.current = intervalId;

        // Dedicated fast loop for the 360° scan — only fires while scanning, with a
        // busy guard so a slow inference can't pile up overlapping detections.
        const scanIntervalId = setInterval(async () => {
          if (p.stateRef.current !== 'scanning') return;
          if (p.scanBusyRef.current) return; // previous frame still running → self-throttle
          p.scanBusyRef.current = true;
          try { await runScanDetection(); }
          finally { p.scanBusyRef.current = false; }
        }, SCAN_DETECT_INTERVAL_MS);

        p.scanDetectRef.current = scanIntervalId;
      } catch (err) {
        clearTimeout(loadTimeoutId);
        console.error('[primary] TF.js init failed:', err);
        if (!cancelled) p.setAiLoadError(true);
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(loadTimeoutId);
      p.setAiReady(false);
      if (p.detectionRef.current) { clearInterval(p.detectionRef.current); p.detectionRef.current = null; }
      if (p.scanDetectRef.current) { clearInterval(p.scanDetectRef.current); p.scanDetectRef.current = null; }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.webrtcActiveState]);
}
