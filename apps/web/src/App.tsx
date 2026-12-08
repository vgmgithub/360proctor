import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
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
  type RoomPausedPayload,
  type RtcRestartRequestPayload,
  type PhoneMovedPayload,
} from '@360/shared';

import {
  SERVER_URL, API_BASE, RTC_CONFIG, UNPAIR_REASONS,
  SCAN_DURATION, SCAN_MOTION_THRESHOLD, SCAN_FRAME_SAMPLE_MS, FACE_STREAK_REQ,
  SCAN_THREAT_MIN_SCORE, SCAN_THREAT_DEFAULT_SCORE, SCAN_MIN_THREAT_FRAMES, SCAN_DETECT_INTERVAL_MS,
  HEADING_CLUSTER_DEG, HEADING_MIN_CLUSTER_HITS, SCAN_PERSON_PRESENCE_SCORE,
  FLAG_CONFIG, FLAG_ALERT_MESSAGE, FLAG_TYPES, FLAG_THRESHOLDS_LS_KEY,
  EXAM_FLAG_DEBOUNCE_MS, FLAG_CLEAR_RESET_TICKS,
  ANGLE_EYERATIO_GAP, ANGLE_SAMPLE_WINDOW, ANGLE_MIN_SAMPLES, ANGLE_CONFIRM_TIMEOUT_MS, ANGLE_SAMPLE_INTERVAL_MS,
  LA_YAW_DELTA, LA_PITCH_DELTA, DETECT_FLAG_COOLDOWN_MS,
  FACING_PHONE_MS, FRONTAL_EYE_RATIO, FRONTAL_RATIO_MARGIN,
  NO_FACE_SUSTAIN_TICKS, MULTI_FACE_SUSTAIN_TICKS, MULTI_FACE_MIN_SCORE, PERSON_MERGE_IOU, PERSON_MERGE_CONTAIN,
  MULTI_FACE_MIN_SCORE_SEC, PERSON_MERGE_IOU_SEC, PERSON_MERGE_CONTAIN_SEC, MULTI_FACE_SUSTAIN_TICKS_SEC,
  SCAN_MIN_ROTATION_DEG, SCAN_HEADING_BIN_DEG, ADVISORY_CONFIG, PHONE_MOVED_THRESHOLD_DEG, PHONE_MOVED_DEBOUNCE_MS,
  ANGLE_SAME_TIMEOUT_MS, APP_VERSION, APP_BUILD_TAG,
  SCREEN_TRACK_MIN_HITS, SCREEN_TRACK_WRAP_TAIL_TICKS,
  SCAN_MIN_DISTINCT_SCENES, SCAN_SCENE_MIN_SAMPLES, SCAN_LAPTOP_SEEN_MIN_FRAMES,
  LOW_LIGHT_LUMA, LOW_LIGHT_RECOVER_LUMA, LOW_LIGHT_SUSTAIN_MS,
} from './lib/constants.js';
import type { FlagStatus, FlagSnapshot, TimelineSnapshot, DetectedObject, RtcState, PairingState, CamState, SecScanState, PrimaryState, DebugFlagInputs } from './lib/types.js';
import { SifyLogo } from './components/SifyLogo.js';
import { UpdateButton } from './components/UpdateButton.js';
import { StepBar } from './components/StepBar.js';
import { VideoTile } from './components/VideoTile.js';
import { StatusBar } from './components/StatusBar.js';
import { ExamStatusPanel } from './components/ExamStatusPanel.js';
import { FaceMeter } from './components/FaceMeter.js';
import { InstallGuide } from './components/InstallGuide.js';
import { QrScanGate } from './components/QrScanGate.js';
import { ExamTimeline } from './components/ExamTimeline.js';
import {
  clusterHeadingCounts, getFrameDifference, distinctObjectCount, distinctPersonCount,
  distinctScreenCount, boxIoU, containedFraction, readFacePose, fmtYaw,
  type FacePose, type ScreenTrack,
} from './lib/detection.js';
import { scanIssueLabel, scanIssueAdvice, lookAwayLabel, loadFlagThresholds } from './lib/messages.js';
import {
  getSupportedMimeType, startChunkedRecorder, captureVideoFrame, captureVideoFrameWithBoxes, drawBoxes,
} from './lib/media.js';
import { detectRole, answerOffer } from './lib/webrtc.js';
import { useDetectionLoop } from './hooks/useDetectionLoop.js';
import { usePrimarySocket } from './hooks/usePrimarySocket.js';
import { usePrimaryWebRTC } from './hooks/usePrimaryWebRTC.js';

// (constants + pure helpers now live in ./lib/* — see imports above)

// ─── Primary view ──────────────────────────────────────────────────────────────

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
  // Advisory-only evidence (looking-away, camera-angle changes, phone movement)
  // — never counted toward termination, so kept separate from flagSnapshots
  // (which backs the violation counters/cards). Flat + chronological; feeds the
  // exam timeline strip alongside the violations. (v3.5.34)
  const [advisorySnapshots, setAdvisorySnapshots] = useState<TimelineSnapshot[]>([]);
  const [expandedFlag,  setExpandedFlag]  = useState<ExamFlagType | null>(null);
  const [activeAlert,   setActiveAlert]   = useState<string | null>(null);
  const [aiReady,       setAiReady]       = useState(false);  // TF.js model loaded
  const [aiLoadError,   setAiLoadError]   = useState(false);  // model load failed/timed out — was silent before
  const [angleOk,       setAngleOk]       = useState<boolean | null>(null); // null=not yet checked
  const [angleConfirmed, setAngleConfirmed] = useState(false); // examiner confirmed angle before starting exam
  // v3.5.36 — true only when angleOk===true came from a REAL majority-vote
  // verdict, not the poseError/timeout fallbacks (which also default to "ok"
  // without ever measuring anything). Gates the "verified" wording on the
  // face-check ready screen so it never claims a check that didn't happen.
  const [angleVerified, setAngleVerified] = useState(false);
  // v3.5.38 — seconds left before the same-angle warning stops hard-blocking and
  // lets the candidate proceed (unverified). null = countdown not active.
  const [angleWarnLeft, setAngleWarnLeft] = useState<number | null>(null);
  const [lookingAway,   setLookingAway]   = useState(false);
  const [lookingAwayDir, setLookingAwayDir] = useState<LookAwayDirection | null>(null); // L/R/U/D
  const [faceMissing,   setFaceMissing]   = useState({ primary: false, secondary: false });
  const [facingPhone,   setFacingPhone]   = useState(false); // candidate looking at the phone mid-exam
  // v3.5.14 — debug overlay: live face-yaw readouts for both cameras, for tuning thresholds.
  const [debug,         setDebug]         = useState(false);
  const [debugFlag,     setDebugFlag]     = useState<'angle' | ExamFlagType>('angle');
  const [debugVals,     setDebugVals]     = useState<{ pYaw: number | null; sYaw: number | null; diff: number | null; facing: boolean | null; pEyeR: number | null; sEyeR: number | null; pFrontal: boolean | null; sFrontal: boolean | null; pPitch: number | null; pitchBase: number | null }>({ pYaw: null, sYaw: null, diff: null, facing: null, pEyeR: null, sEyeR: null, pFrontal: null, sFrontal: null, pPitch: null, pitchBase: null });
  // v3.5.35 — debug panel expansion: live angle-vote buffer, live per-camera
  // detection inputs behind each violation flag, and the v3.5.31+ health
  // signals (frozen-feed, phone-movement) that predate the panel and weren't
  // surfaced anywhere before.
  const [angleBuffer,     setAngleBuffer]     = useState<boolean[]>([]);
  const [debugFlagInputs, setDebugFlagInputs] = useState<DebugFlagInputs | null>(null);
  const [roomStale,        setRoomStale]        = useState(false);
  const [lastFramesDecoded, setLastFramesDecoded] = useState<number | null>(null);
  const [lastPhoneMoved,   setLastPhoneMoved]   = useState<{ delta: number; ts: number } | null>(null);
  // v3.5.19 — editable per-flag termination limits (default = last-used / FLAG_CONFIG).
  const [flagThresholds, setFlagThresholds] = useState<Record<ExamFlagType, number>>(loadFlagThresholds);
  const [alertLog,       setAlertLog]       = useState<Array<{ts: string; msg: string; kind: 'ok'|'warn'|'err'}>>([]);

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
  const detectBusyRef     = useRef(false); // guards against overlapping 1 Hz exam/face-check ticks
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
  // Live seat-check during the scan (v3.5.31) — catches a step-out mid-scan
  // immediately, instead of only as a post-scan average (see "no candidate" below).
  const scanAbsentStreakRef  = useRef(0);
  const scanLeftSeatRef      = useRef(false);
  const scanLeftSeatFrameRef = useRef<string | null>(null);
  // Scan hardening (v3.5.40): fast-loop tick counter, cross-frame screen
  // tracker (Layer 3), laptop-visibility counter (REQ S-2), and scene-diversity
  // keyframes. All reset per scan by resetScanAccumulators.
  const scanTickRef              = useRef(0);
  const scanScreenTracksRef      = useRef<ScreenTrack[]>([]);
  const scanLastAnyScreenTickRef = useRef(-999);
  const scanLaptopFramesRef      = useRef(0);
  const scanSceneKeyframesRef    = useRef<Float32Array[]>([]);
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
  const angleGaveUpRef       = useRef(false);         // same-angle timeout gave up → stop re-blocking (v3.5.38)
  const angleRecheckUntilRef = useRef<number>(0);     // mid-exam: angle re-measured only until this time (set on phone move)
  const lookingAwayStreakRef = useRef(0);
  const lookingAwayActiveRef = useRef(false);
  const lookingAwayDirRef    = useRef<LookAwayDirection | null>(null); // current away direction
  const pitchBaselineRef     = useRef<number | null>(null);            // calibrated forward pitch
  const scanTimeoutRef       = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Secondary-device guidance (v3.5.12): track facing-phone duration + last sent hint.
  const secFacingSinceRef    = useRef(0);   // when the candidate started facing the phone
  const lastSecHintRef       = useRef<'no_face' | 'facing_phone' | 'ok'>('ok');
  const lastSecAngleWarnRef  = useRef(false); // last angleWarn value sent to secondary
  const lastSecExamActiveRef = useRef(false); // last examActive value sent to secondary (v3.5.36)
  const lastPPoseRef       = useRef<FacePose | null>(null); // last primary (laptop) head pose
  const lastSPoseRef       = useRef<FacePose | null>(null); // last secondary (phone) head pose
  const lastYawTimeRef     = useRef(0);                     // when those poses were captured
  const lastAlertedAngleOkRef = useRef<boolean | null>(null); // last verdict the mid-exam alert reacted to (v3.5.39)
  const terminatingFlagRef = useRef<ExamFlagType | null>(null); // flag that hit 0 remaining
  const terminatingCountRef = useRef<number | null>(null);      // its count at termination
  // Frozen room-feed detection (v3.5.31): true while the phone's inbound video
  // has stopped advancing frames despite WebRTC reporting "connected".
  const roomStaleRef          = useRef(false);
  const lastFramesDecodedRef  = useRef<number | null>(null);
  const roomStaleStreakRef    = useRef(0);

  useEffect(() => { sessionIdRef.current = sessionId; }, [sessionId]);
  useEffect(() => { stateRef.current = state; }, [state]);

  // Flattened, chronological evidence timeline (v3.5.32, extended v3.5.34):
  // every counted-violation frame PLUS every advisory-only frame (looking-away,
  // camera-angle changes, phone movement), merged and sorted oldest → newest.
  // Drives <ExamTimeline> on the exam page — advisory entries are visually
  // distinguished there (kind: 'advisory') since they never count toward
  // termination, only the 5 real ExamFlagTypes below do.
  const timelineSnaps = useMemo<TimelineSnapshot[]>(() => {
    const all: TimelineSnapshot[] = [];
    for (const [flagType, snaps] of Object.entries(flagSnapshots) as [ExamFlagType, FlagSnapshot[]][]) {
      const cfg = FLAG_CONFIG[flagType];
      for (const s of snaps ?? []) all.push({ ...s, kind: 'violation', label: cfg.label, icon: cfg.icon });
    }
    all.push(...advisorySnapshots);
    return all.sort((a, b) => a.ts - b.ts);
  }, [flagSnapshots, advisorySnapshots]);

  // Feed alert log from activeAlert changes and looking-away activations
  useEffect(() => {
    if (!activeAlert) return;
    const ts = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    setAlertLog(prev => [{ ts, msg: activeAlert, kind: 'warn' as const }, ...prev].slice(0, 10));
  }, [activeAlert]);

  useEffect(() => {
    if (!lookingAway || !lookingAwayDir) return;
    const dirLabel: Record<string, string> = { L: 'Left', R: 'Right', U: 'Up', D: 'Down' };
    const ts = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    setAlertLog(prev => [{ ts, msg: `Looking away — ${dirLabel[lookingAwayDir] ?? lookingAwayDir}`, kind: 'warn' as const }, ...prev].slice(0, 10));
  }, [lookingAway, lookingAwayDir]);
  // Reset angle-confirmed gate whenever we leave the ready state (face lost, scan retry, etc.)
  useEffect(() => { if (state !== 'ready') setAngleConfirmed(false); }, [state]);
  useEffect(() => { angleOkRef.current = angleOk; }, [angleOk]);
  useEffect(() => { debugRef.current = debug; }, [debug]);

  // v3.5.38 — live countdown for the same-angle warning. Reads the SAME clock
  // (angleConfirmStartRef) the detection loop's same-angle timeout uses, so the
  // number shown here is exactly in step with when the loop stops hard-blocking
  // and flips angleOk→true (at which point this card disappears). Only ticks
  // while the blocking warning is actually on screen.
  useEffect(() => {
    if (state !== 'front_cam' || angleOk !== false) { setAngleWarnLeft(null); return; }
    const tick = () => {
      const started = angleConfirmStartRef.current;
      if (!started) { setAngleWarnLeft(null); return; }
      const left = Math.ceil((ANGLE_SAME_TIMEOUT_MS - (Date.now() - started)) / 1000);
      setAngleWarnLeft(left > 0 ? left : 0);
    };
    tick();
    const id = setInterval(tick, 500);
    return () => clearInterval(id);
  }, [state, angleOk]);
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

  // ── Low light on the LAPTOP webcam (v3.5.50) ────────────────────────────────
  // Sample the webcam into a tiny canvas once a second; warn when the average
  // brightness stays low for ~2 s (same limits as the phone).
  useEffect(() => {
    if (!['paired', 'scanning', 'processing', 'front_cam', 'ready', 'exam'].includes(state)) return;
    const canvas = document.createElement('canvas');
    canvas.width = 32; canvas.height = 24;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let dark = false, since = 0;
    const id = setInterval(() => {
      const v = localVideoRef.current;
      if (!ctx || !v || v.readyState < 2) return;
      ctx.drawImage(v, 0, 0, 32, 24);
      const d = ctx.getImageData(0, 0, 32, 24).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      const luma = sum / (d.length / 4);
      const want = dark ? luma < LOW_LIGHT_RECOVER_LUMA : luma < LOW_LIGHT_LUMA;
      if (want === dark) { since = 0; return; }
      if (!since) since = Date.now();
      if (Date.now() - since < LOW_LIGHT_SUSTAIN_MS) return;
      dark = want; since = 0;
      showAlert(dark
        ? '💡 Your laptop camera is too dark — please sit in a well-lit place or turn on a light.'
        : '✅ Laptop camera lighting is OK now', dark ? 12000 : 4000);
    }, 1000);
    return () => clearInterval(id);
  }, [state, showAlert]);

  // Capped at 40 — an advisory feed running the whole exam could otherwise grow
  // unbounded; the newest evidence is what matters for the timeline strip.
  const addAdvisorySnapshot = useCallback((snap: TimelineSnapshot) => {
    setAdvisorySnapshots(prev => [...prev, snap].slice(-40));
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
  usePrimarySocket({
    socketRef, primaryTokenRef, stateRef, pcRef, sessionIdRef, scanHeadingRef, scanHeadingSeenRef, terminatingFlagRef,
    terminatingCountRef, remoteVideoRef, setFlagSnapshots,
    localVideoRef, angleSamplesRef, angleConfirmStartRef, angleOkRef,
    lastAngleCheckRef, angleGaveUpRef, angleRecheckUntilRef, // v3.5.41 — phone-move re-check completion
    setState, setFlagStatuses, setAngleOk, setAngleVerified, showAlert, addAdvisorySnapshot, setLastPhoneMoved,
  });

  // ── WebRTC: start when paired, stay alive through all active states ─────────
  const webrtcActiveState = ['paired','scanning','processing','scan_issues','front_cam','ready','exam'].includes(state);

  usePrimaryWebRTC({
    webrtcActiveState, cleanupWebRTC,
    sessionIdRef, socketRef, pcRef, localStreamRef, recorderRef, localVideoRef, remoteVideoRef,
    setRtcState, setHasRemote,
  });

  // ── AI detection ────────────────────────────────────────────────────────────
  // Loads COCO-SSD + face-api, then runs the 1 Hz exam/face-check loop and the
  // fast 360°-scan loop. Extracted into a dedicated hook (v3.5.30) — see
  // hooks/useDetectionLoop.ts. All refs below are owned here and passed by
  // reference, so behaviour is unchanged from the previous inline version.
  useDetectionLoop({
    webrtcActiveState,
    localVideoRef, remoteVideoRef, localCanvasRef, remoteCanvasRef,
    socketRef, sessionIdRef, stateRef, pcRef,
    roomStaleRef, lastFramesDecodedRef, roomStaleStreakRef,
    detectionRef, scanDetectRef, scanBusyRef, detectBusyRef,
    lastFlagRef, flagClearRef, flagThresholdsRef, noFaceStreakRef, multiFaceStreakRef,
    scanDetectionsRef, scanPrimaryFramesRef, scanPrimaryPersonFramesRef, scanScreenWindowRef, scanHeadingRef,
    scanAbsentStreakRef, scanLeftSeatRef, scanLeftSeatFrameRef,
    scanTickRef, scanScreenTracksRef, scanLastAnyScreenTickRef, scanLaptopFramesRef, scanSceneKeyframesRef,
    faceApiRef, debugRef, faceStreakRef, angleOkRef, lastAngleCheckRef, angleSamplesRef, angleConfirmStartRef, angleGaveUpRef, angleRecheckUntilRef,
    pitchBaselineRef, lastPPoseRef, lastSPoseRef, lastYawTimeRef, lastAlertedAngleOkRef,
    facingPhoneRef, secFacingSinceRef, lastSecHintRef, lastSecAngleWarnRef, lastSecExamActiveRef,
    lookingAwayStreakRef, lookingAwayActiveRef, lookingAwayDirRef,
    setAiLoadError, setAiReady, setDebugVals, setFaceCount, setFaceStreak, setExamEnabled,
    setAngleOk, setAngleVerified, setState, setLookingAway, setLookingAwayDir, setFacingPhone, setFaceMissing, setFlagSnapshots,
    showAlert, addAdvisorySnapshot,
    setAngleBuffer, setDebugFlagInputs, setRoomStale, setLastFramesDecoded,
  });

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
        } else {
          // ── Layer 3 (v3.5.40): sensor-less cross-TIME screen check ─────────
          // No heading data (iOS permission denied / no sensor), so positions
          // can't be told apart — but the screen TRACKER still can: a screen
          // re-appearing after a real disappearance gap forms a separate track.
          // Reported as a "review" issue (soft) because a full-circle pan
          // legitimately revisits the FIRST screen at the end — non-first
          // tracks born in the wrap-tail are treated as ambiguous and not
          // counted. Before v3.5.40 this branch just logged and silently
          // merged a later second laptop into the original (the root cause of
          // "another laptop appearing later is treated as the original").
          const totalTicks = scanTickRef.current;
          const tracks     = scanScreenTracksRef.current;
          const solid      = tracks.filter(t => t.hits >= SCREEN_TRACK_MIN_HITS);
          const counted    = solid.filter(t => t.id === 1 || t.firstTick <= totalTicks - SCREEN_TRACK_WRAP_TAIL_TICKS);
          if (counted.length >= 2) {
            const bestScore = counted.reduce((m, t) => Math.max(m, t.bestScore), 0);
            issues.push({ label: scanIssueLabel('screen_times', 'secondary', counted.length), confidence: bestScore * 0.75, source: 'secondary' });
            for (const t of counted.slice(0, 2)) {
              if (t.bestFrame) persistentThreats.push({ label: 'laptop', confidence: t.bestScore * 0.75, source: 'secondary', frame: t.bestFrame, count: counted.length });
            }
            console.log(`[scan] no heading data — tracker found ${counted.length} distinct screen tracks (${tracks.length} total, ${solid.length} solid) — flagged for review`);
          } else if (tracks.length > 0) {
            console.log(`[scan] no heading data — tracker saw ${tracks.length} screen track(s), ${solid.length} solid, ${counted.length} counted (no flag)`);
          }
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

      // ── "Left the seat" during the scan (v3.5.31) ───────────────────────────
      // Distinct from the aggregate "no candidate" check above: this is a live
      // streak caught DURING the scan (see useDetectionLoop's runScanDetection),
      // so it fires even if the candidate stepped out and returned before the
      // scan ended — the aggregate check alone could miss that. Skip if the
      // aggregate check already fired for the same event to avoid a duplicate.
      if (scanLeftSeatRef.current && scanPrimaryPersonFramesRef.current >= SCAN_MIN_THREAT_FRAMES) {
        issues.unshift({ label: scanIssueLabel('left_seat', 'primary', 1), confidence: 1, source: 'primary' });
        if (scanLeftSeatFrameRef.current) {
          persistentThreats.push({ label: 'left_seat', confidence: 1, source: 'primary', frame: scanLeftSeatFrameRef.current, count: 1 });
        }
        console.log('[scan] left-seat: candidate absent from primary for a sustained streak mid-scan');
      }

      // ── Laptop-visibility requirement (v3.5.40, REQ S-2) ─────────────────────
      // The room scan must show the exam laptop at least once — a pan that never
      // shows the exam machine proves nothing about its surroundings. Gated on
      // the scan loop having genuinely sampled the room feed (ticks + at least
      // one scene keyframe) so a degenerate scan (video never flowed) doesn't
      // false-flag; that case fails on its own terms anyway.
      if (scanTickRef.current >= SCAN_SCENE_MIN_SAMPLES &&
          scanSceneKeyframesRef.current.length > 0 &&
          scanLaptopFramesRef.current < SCAN_LAPTOP_SEEN_MIN_FRAMES) {
        issues.push({ label: scanIssueLabel('laptop_missing', 'secondary', 1), confidence: 1, source: 'secondary' });
        console.log(`[scan] laptop-missing: screens seen in ${scanLaptopFramesRef.current}/${scanTickRef.current} ticks`);
      }

      // ── Scene-diversity check (v3.5.40) ──────────────────────────────────────
      // Defends what the phone's IMU + motion gates cannot: rotating in place at
      // the ceiling, or panning one blank wall, passes rotation AND motion but
      // produces very few distinct scene keyframes. Judged only when the loop
      // sampled enough ticks and the signature pipeline actually ran.
      {
        const distinctScenes = scanSceneKeyframesRef.current.length;
        if (scanTickRef.current >= SCAN_SCENE_MIN_SAMPLES &&
            distinctScenes > 0 && distinctScenes < SCAN_MIN_DISTINCT_SCENES) {
          issues.push({ label: scanIssueLabel('low_scene_diversity', 'secondary', distinctScenes), confidence: 1, source: 'secondary' });
          console.log(`[scan] low scene diversity: ${distinctScenes} distinct scenes (< ${SCAN_MIN_DISTINCT_SCENES})`);
        } else {
          console.log(`[scan] scene diversity: ${distinctScenes} distinct scenes over ${scanTickRef.current} ticks`);
        }
      }

      if (issues.length === 0) {
        if (threats.length > 0)
          console.log(`[scan] ${threats.length} transient detection(s) discarded — none persisted ≥${SCAN_MIN_THREAT_FRAMES} frames`);
        socketRef.current?.emit(SocketEvents.SESSION_SCAN_OK, { sessionId: sid } as ScanOkPayload);
        setState('front_cam');
        faceStreakRef.current = 0; setFaceStreak(0); setExamEnabled(false);
        // Fresh face-check → reset the camera-angle verdict + samples.
        angleSamplesRef.current = []; angleConfirmStartRef.current = 0; angleGaveUpRef.current = false;
        angleOkRef.current = null; setAngleOk(null); setAngleVerified(false);
        lastAlertedAngleOkRef.current = null;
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
    scanAbsentStreakRef.current = 0;
    scanLeftSeatRef.current = false;
    scanLeftSeatFrameRef.current = null;
    // v3.5.40 scan-hardening accumulators
    scanTickRef.current = 0;
    scanScreenTracksRef.current = [];
    scanLastAnyScreenTickRef.current = -999;
    scanLaptopFramesRef.current = 0;
    scanSceneKeyframesRef.current = [];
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
    setAdvisorySnapshots([]);
    setExpandedFlag(null);
    setAngleBuffer([]);
    setDebugFlagInputs(null);
    setRoomStale(false);
    setLastFramesDecoded(null);
    setLastPhoneMoved(null);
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
    angleGaveUpRef.current    = false;
    angleRecheckUntilRef.current = 0;
    angleOkRef.current        = null;
    setAngleOk(null);
    setAngleVerified(false);
    setAngleWarnLeft(null);
    lastAlertedAngleOkRef.current = null;
    lastSecExamActiveRef.current = false;
    lastSecHintRef.current      = 'ok';
    lastSecAngleWarnRef.current = false;
    secFacingSinceRef.current   = 0;
    facingPhoneRef.current      = false;
    setFacingPhone(false);
    setFaceMissing({ primary: false, secondary: false });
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
          <span className="build-tag" title={`Build: ${APP_BUILD_TAG}`}>{APP_VERSION}</span>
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

          {/* v3.5.35 — always-visible health signals (frozen-feed, phone-moved).
              Session-wide, not tied to whichever flag is selected below. */}
          <div className="debug-panel__row"><span>Room feed</span>
            <b style={{ color: roomStale ? 'var(--err)' : 'var(--ok)' }}>{roomStale ? 'FROZEN' : 'live'}</b>
          </div>
          <div className="debug-panel__row"><span>framesDecoded</span><b>{lastFramesDecoded ?? '—'}</b></div>
          <div className="debug-panel__row"><span>Last phone move</span>
            <b>{lastPhoneMoved ? `${lastPhoneMoved.delta.toFixed(0)}° @ ${new Date(lastPhoneMoved.ts).toLocaleTimeString()}` : '—'}</b>
          </div>
          <hr className="debug-panel__hr" />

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
              <div className="debug-panel__row"><span>vote buffer</span>
                <b>{angleBuffer.length === 0 ? '—' : angleBuffer.map(v => v ? '✓' : '✗').join(' ')}</b>
              </div>
              <hr className="debug-panel__hr" />
              <div className="debug-panel__row"><span>Primary pitch</span><b>{fmtYaw(debugVals.pPitch)}</b></div>
              <div className="debug-panel__row"><span>pitch baseline</span><b>{fmtYaw(debugVals.pitchBase)}</b></div>
              <div className="debug-panel__row"><span>away Δ yaw / pitch (iTest)</span><b>{LA_YAW_DELTA} / {LA_PITCH_DELTA}</b></div>
              <div className="debug-panel__row"><span>looking away</span>
                <b style={{ color: lookingAway ? 'var(--err)' : 'var(--ok)' }}>
                  {lookingAway ? (lookingAwayDir ?? 'YES') : 'no'}
                </b>
              </div>
              {/* pitch direction corrected v3.5.34 — real-device testing showed high = down */}
              <div className="debug-panel__hint">eyeR: high = frontal · low = profile · pitch: high = down, low = up</div>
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
                  <div className="debug-panel__row"><span>Cooldown</span><b>{DETECT_FLAG_COOLDOWN_MS / 1000}s</b></div>

                  {/* v3.5.35 — live per-camera inputs: WHY is this flag firing/not
                      firing right now, not just the after-the-fact counter above.
                      Only populated during the exam (Step 4) — tab_switch is a
                      browser event, not COCO-driven, so it has none to show. */}
                  {ft !== 'tab_switch' && (
                    <>
                      <hr className="debug-panel__hr" />
                      <div className="debug-panel__hint" style={{ marginBottom: 4 }}>Live inputs (💻 laptop / 📱 room)</div>
                      {!debugFlagInputs ? (
                        <div className="debug-panel__hint">— not in exam yet</div>
                      ) : ft === 'no_face' ? (
                        <>
                          <div className="debug-panel__row"><span>Person count</span><b>{debugFlagInputs.primary.personCount} / {debugFlagInputs.secondary.personCount}</b></div>
                          <div className="debug-panel__row"><span>Absent streak</span><b>{debugFlagInputs.primary.noFaceStreak} / {debugFlagInputs.secondary.noFaceStreak}</b></div>
                          <div className="debug-panel__row"><span>fires at streak ≥</span><b>{NO_FACE_SUSTAIN_TICKS}</b></div>
                        </>
                      ) : ft === 'multi_face' ? (
                        <>
                          <div className="debug-panel__row"><span>Distinct people</span><b>{debugFlagInputs.primary.distinctPeople} / {debugFlagInputs.secondary.distinctPeople}</b></div>
                          <div className="debug-panel__row"><span>2nd-person streak</span><b>{debugFlagInputs.primary.multiFaceStreak} / {debugFlagInputs.secondary.multiFaceStreak}</b></div>
                          <div className="debug-panel__row"><span>fires at streak ≥</span><b>{MULTI_FACE_SUSTAIN_TICKS} / {MULTI_FACE_SUSTAIN_TICKS_SEC}</b></div>
                        </>
                      ) : ft === 'mobile_detected' ? (
                        <div className="debug-panel__row"><span>Phones seen</span><b>{debugFlagInputs.primary.phones} / {debugFlagInputs.secondary.phones}</b></div>
                      ) : ft === 'laptop_detected' ? (
                        <>
                          <div className="debug-panel__row"><span>Devices seen</span><b>{debugFlagInputs.primary.devices} / {debugFlagInputs.secondary.devices}</b></div>
                          <div className="debug-panel__row"><span>fires at ≥</span><b>1 / 2</b></div>
                        </>
                      ) : null}
                    </>
                  )}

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
          <>
            {state === 'exam' && activeAlert && (
              <div className="alert alert--danger" role="alert" style={{ marginBottom: 10 }}>{activeAlert}</div>
            )}
          <div className={state === 'exam' ? 'exam-shell' : ''}>
            <div className={state === 'exam' ? 'exam-cam-col' : ''}>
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
            </div>
            {state === 'exam' && (
              <ExamStatusPanel
                faceCount={faceCount}
                angleOk={angleOk}
                lookingAway={lookingAway}
                lookingAwayDir={lookingAwayDir}
                flagStatuses={flagStatuses}
                flagThresholds={flagThresholds}
                alertLog={alertLog}
              />
            )}
          </div>
          </>
        )}

        {/* ── paired ────────────────────────────────────────────────────── */}
        {state === 'paired' && (
          <>
            {aiLoadError ? (
              <section className="card card--center">
                <p className="hero-title" style={{ fontSize: 15, marginBottom: 4 }}>⚠️ Couldn't load the AI detection models</p>
                <p className="muted small">This usually means a slow or blocked network connection. Please check your connection and try again.</p>
                <button className="btn btn--primary" onClick={() => window.location.reload()}>Try again</button>
              </section>
            ) : (rtcState !== 'connected' || !hasRemote || !aiReady) ? (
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
                  {angleWarnLeft !== null && angleWarnLeft > 0 ? (
                    <p className="muted small">Checking again automatically… continuing in <strong>{angleWarnLeft}s</strong> if it can't be confirmed.</p>
                  ) : (
                    <p className="muted small">Checking again automatically…</p>
                  )}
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
                ) : angleVerified ? (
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
                ) : (
                  // v3.5.36 — reached here via the poseError/timeout fallback (angleOk
                  // defaulted to true so the candidate never gets stuck), NOT a genuine
                  // majority-vote check — say so honestly instead of claiming "verified".
                  <>
                    <p className="ok-text">⚠️ Checks passed (angle unverified)</p>
                    <p className="muted small" style={{ maxWidth: 300, textAlign: 'center' }}>
                      Camera angle could not be automatically verified.<br />
                      Please visually confirm the phone is placed 30–45° to the side of the laptop before proceeding.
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
            {(faceMissing.primary || faceMissing.secondary) && (
              <div className="looking-away-banner" role="alert" style={{ background: 'var(--err)' }}>
                ⚠️ Face not visible on the {faceMissing.primary && faceMissing.secondary ? 'laptop and phone cameras'
                  : faceMissing.primary ? 'laptop camera' : 'phone camera'} — <strong>sit in front of the camera</strong>
              </div>
            )}
            {facingPhone && (
              <div className="looking-away-banner" role="alert">
                📱 Don't look at the secondary device — <strong>watch the primary screen and take the exam</strong>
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
            <ExamTimeline items={timelineSnaps} />
          </>
        )}

        {/* ── frozen (mobile disconnected) ──────────────────────────────── */}
        {state === 'frozen' && (
          <div className="freeze-overlay">
            <div className="freeze-box">
              <h2>📵 Exam Frozen</h2>
              <p>Mobile device disconnected. If the candidate reopens the app and taps
                “Resume session”, the exam continues automatically. Otherwise select a reason and re-pair.</p>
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
                {termFlag ? (
                  <p>
                    <strong>Reason: {FLAG_CONFIG[termFlag].icon} {FLAG_CONFIG[termFlag].label}</strong> — violation
                    limit reached ({terminatingCountRef.current ?? flagStatuses[termFlag]?.count ?? FLAG_CONFIG[termFlag].threshold}
                    /{flagStatuses[termFlag]?.threshold ?? FLAG_CONFIG[termFlag].threshold}).
                  </p>
                ) : (
                  <p>Your exam session has been terminated due to repeated violations.</p>
                )}
                <p className="muted small">Please contact your examiner to reschedule.</p>

                {termFlag && termSnaps.length === 0 && (
                  <p className="muted small">No snapshot could be captured (camera feed was unavailable).</p>
                )}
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

// ─── Secondary view ────────────────────────────────────────────────────────────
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
  // v3.5.31 — separate verdict for the pan-rotation check (see scanHeadingBinsRef
  // below). null = not applicable (no sensor data this scan, or motion already
  // failed first), so the retry card can show the RIGHT message to the candidate.
  const [scanRotationOk, setScanRotationOk] = useState<boolean | null>(null);
  // v3.5.12 — guidance from the primary about THIS phone's own camera view.
  const [secHint,      setSecHint]      = useState<'no_face' | 'facing_phone' | 'ok' | null>(null);
  const [secAngleWarn, setSecAngleWarn] = useState(false); // true = phone at same angle as laptop
  // v3.5.36 — true once "Take Exam" has been clicked on the primary. Gates the
  // 'facing_phone' hint ("please face the laptop"), which is a false alarm
  // during face-check — the candidate is expected to glance at the phone then
  // (e.g. reading the angle-check screen), so it only makes sense once the
  // exam is actually running.
  const [examActive, setExamActive] = useState(false);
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
  // Pan-rotation coverage (v3.5.31, fixed v3.5.40) — proves the phone actually
  // turned around the room instead of e.g. being waved at the ceiling (which
  // passes the motion check but covers almost no rotation). v3.5.40: tracks the
  // set of DISTINCT heading bins visited (coverage = bins × SCAN_HEADING_BIN_DEG)
  // instead of accumulating Σ|Δheading| — the old sum let ±20° wiggling or plain
  // sensor jitter inflate past the 270° gate without any real turn. Only
  // meaningful if the sensor actually reported (scanHeadingCapturedRef).
  const scanHeadingBinsRef     = useRef<Set<number>>(new Set());
  const scanHeadingCapturedRef = useRef(false);
  // Sensor-based phone-movement detection during the exam (v3.5.34) — separate
  // listener/baseline from the scan's (that one only runs for the 10s scan
  // window and accumulates total rotation; this one runs continuously through
  // face-check + exam and watches for a sudden DEVIATION from a resting spot).
  const examOrientCleanupRef  = useRef<null | (() => void)>(null);
  const examBaselineHeadingRef = useRef<number | null>(null);
  const lastPhoneMovedEmitRef  = useRef(0);
  const recorderRef     = useRef<MediaRecorder | null>(null);
  const streamRef       = useRef<MediaStream | null>(null);
  const isPairedRef     = useRef(false);
  const camStartedRef   = useRef(false);
  const socketInitRef   = useRef(false);

  useEffect(() => { sessionIdRef.current = sessionId; }, [sessionId]);
  useEffect(() => { streamRef.current = stream; }, [stream]);

  // ── Room-camera pause: tell the primary when this tab is backgrounded / the
  // phone screen locks (v3.5.29). Video capture pauses on most mobile browsers
  // when this happens, but WebRTC often keeps reporting "connected" — without
  // this signal the room silently stops being watched. visibilitychange fires
  // reliably for both app-switch and screen-lock.
  //
  // v3.5.31 — on RESUME, also self-heal: ask the primary for an ICE restart
  // (a backgrounded connection frequently sits stale even once foregrounded).
  //
  // v3.5.39 — ALWAYS re-acquire a fresh camera capture on resume, not just when
  // track.readyState === 'ended'. Most mobile browsers suspend actual frame
  // delivery while backgrounded/locked but leave the track reporting 'live' —
  // so checking readyState alone missed the common case, leaving the phone's
  // OWN local preview frozen on the last frame from before backgrounding (the
  // remote/primary side could still look fine since it's a separate pipeline).
  // A fresh getUserMedia stream fixes the local preview directly, AND the
  // existing replaceTrack effect below hot-swaps it into the outgoing WebRTC
  // send — no renegotiation needed in the common case. The ICE-restart request
  // stays as a belt-and-braces fallback for the connection layer itself.
  useEffect(() => {
    if (pairingState !== 'active' || camState !== 'active') return;
    const handleVisibility = () => {
      const sid = sessionIdRef.current;
      const sock = socketRef.current;
      if (!sid || !sock) return;
      const resumed = !document.hidden;
      sock.emit(SocketEvents.SESSION_ROOM_PAUSED, {
        sessionId: sid,
        active: document.hidden,
      } as RoomPausedPayload);
      if (resumed) {
        startCamera(facing); // fresh capture — fixes a stale local preview even if readyState never changed
        sock.emit(SocketEvents.RTC_RESTART_REQUEST, { sessionId: sid } as RtcRestartRequestPayload);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pairingState, camState]);

  // ── Sensor-based phone-movement detection during the exam (v3.5.34) ────────
  // Complements the vision-based camera-angle check on the primary, which needs
  // a fresh face-api read on BOTH cameras and can lag several seconds. The
  // orientation sensor is instant: once a resting baseline heading is set, a
  // deviation past PHONE_MOVED_THRESHOLD_DEG means the phone was picked up or
  // repositioned, so this prompts the primary to re-check right away. Runs
  // through face-check AND the exam ('front_cam' covers both on the secondary —
  // see StepBar/scanState). Gracefully unavailable if the orientation
  // permission was denied earlier (during the 360° scan's tap-to-begin) — no
  // listener attaches, and the feature is silently unused, same as the scan's
  // rotation check falling back to motion-only.
  useEffect(() => {
    // v3.5.37 — gate on examActive: this MUST NOT run during face-check. There,
    // the candidate is actively positioning the phone to find the 30–45° angle,
    // and each move ≥ threshold would fire SESSION_PHONE_MOVED, which resets the
    // primary's vision-based angle-check buffer — so the very act of positioning
    // the phone repeatedly wiped the check evaluating it, and it never settled.
    // Phone-movement detection is only meaningful once the exam has started (its
    // purpose: catch a mid-exam reposition after everything's already settled).
    if (pairingState !== 'active' || camState !== 'active' || scanState !== 'front_cam' || !examActive) return;
    examBaselineHeadingRef.current = null; // fresh baseline each time this stretch (re)starts
    let lastSample = 0;
    const onOrient = (e: DeviceOrientationEvent) => {
      const compass = (e as unknown as { webkitCompassHeading?: number }).webkitCompassHeading;
      const heading = typeof compass === 'number' ? compass
                    : typeof e.alpha === 'number'  ? e.alpha
                    : null;
      if (heading === null) return;
      const now = Date.now();
      if (now - lastSample < 500) return; // ~2 Hz — plenty for a pick-up/reposition signal
      lastSample = now;

      if (examBaselineHeadingRef.current === null) {
        examBaselineHeadingRef.current = heading;
        return;
      }
      const delta = Math.abs(((heading - examBaselineHeadingRef.current + 540) % 360) - 180);
      if (delta >= PHONE_MOVED_THRESHOLD_DEG && now - lastPhoneMovedEmitRef.current > PHONE_MOVED_DEBOUNCE_MS) {
        lastPhoneMovedEmitRef.current = now;
        const sid = sessionIdRef.current;
        if (sid) socketRef.current?.emit(SocketEvents.SESSION_PHONE_MOVED, { sessionId: sid, headingDelta: delta } as PhoneMovedPayload);
        // Re-baseline to the NEW position — the vision-based angle check on the
        // primary is the source of truth for whether it's actually a problem;
        // this sensor signal is just a fast trigger, not a repeated alarm.
        examBaselineHeadingRef.current = heading;
      }
    };
    const attachOrient = () => window.addEventListener('deviceorientation', onOrient, true);
    // Permission (iOS 13+) was already requested during the 360° scan's tap-to-
    // begin gesture; if granted then, this resolves immediately without a new
    // prompt. If denied, or the device never needed one, both branches degrade
    // gracefully — no listener attaches, feature silently unused.
    const DOE = (window as unknown as { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } }).DeviceOrientationEvent;
    if (DOE && typeof DOE.requestPermission === 'function') {
      DOE.requestPermission().then(res => { if (res === 'granted') attachOrient(); }).catch(() => { /* denied */ });
    } else {
      attachOrient();
    }
    examOrientCleanupRef.current = () => {
      window.removeEventListener('deviceorientation', onOrient, true);
      examOrientCleanupRef.current = null;
    };
    return () => { examOrientCleanupRef.current?.(); };
  }, [pairingState, camState, scanState, examActive]);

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

    // v3.5.31 — wait for an explicit tap instead of starting immediately. iOS
    // gates the orientation-sensor permission (needed for the pan-rotation
    // check in Fix 3) behind a real user gesture; there was none here before,
    // so the permission prompt silently failed and no heading data ever flowed.
    socket.on(SocketEvents.SESSION_SCAN_REQUEST, (_p: ScanRequestPayload) => {
      setScanState('ready_to_scan');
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
      // v3.5.36 — whether the exam itself has started (vs. still face-checking).
      if (p.examActive !== undefined) setExamActive(p.examActive);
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
    // v3.5.31 — self-healing: only the offerer (primary) can start a WebRTC ICE
    // restart, so a broken SECONDARY connection previously just sat there. On
    // 'failed' ask immediately; on 'disconnected' wait 5s (transient network
    // blips resolve on their own) before asking, so we don't spam a restart
    // request during a brief, self-recovering hiccup.
    let disconnectTimer: ReturnType<typeof setTimeout> | null = null;
    const requestRestart = () => {
      const sid = sessionIdRef.current;
      if (sid && socketRef.current) {
        socketRef.current.emit(SocketEvents.RTC_RESTART_REQUEST, { sessionId: sid } as RtcRestartRequestPayload);
      }
    };
    pc.onconnectionstatechange = () => {
      const s = pc.connectionState;
      if (disconnectTimer) { clearTimeout(disconnectTimer); disconnectTimer = null; }
      if (s === 'connected')    setRtcState('connected');
      if (s === 'connecting')   setRtcState('connecting');
      if (s === 'disconnected') {
        setRtcState('connecting');
        disconnectTimer = setTimeout(() => {
          if (pc.connectionState === 'disconnected') requestRestart();
        }, 5000);
      }
      if (s === 'failed') { setRtcState('failed'); requestRestart(); }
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
    setScanState('scanning');
    if (scanTimerRef.current) { clearInterval(scanTimerRef.current); scanTimerRef.current = null; }
    scanOrientCleanupRef.current?.();
    if (scanRecorderRef.current?.state !== 'inactive') scanRecorderRef.current?.stop();
    scanChunksRef.current = [];
    scanMotionRef.current = [];
    scanLastFrameRef.current = null;
    setScanMotionOk(null); // reset motion check state
    scanHeadingBinsRef.current = new Set();
    scanHeadingCapturedRef.current = false;
    setScanRotationOk(null);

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
      scanHeadingCapturedRef.current = true;

      // Pan-rotation COVERAGE (v3.5.40): record which heading bin this sample
      // falls in. Coverage = distinct bins × bin size. Runs on EVERY sensor
      // event (not the throttled-for-network path below) so coverage isn't
      // under-counted by the ~8 Hz emit rate. Unlike the old Σ|Δheading| sum,
      // revisiting the same bins (wiggle, jitter, back-and-forth) adds nothing.
      const normalized = ((heading % 360) + 360) % 360;
      scanHeadingBinsRef.current.add(Math.floor(normalized / SCAN_HEADING_BIN_DEG));

      const now = Date.now();
      if (now - lastHeadingEmit < 120) return; // ~8 Hz throttle (network emit only)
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

      // ── Pan-rotation coverage check (v3.5.31, fixed v3.5.40) ──────────────
      // The motion check alone only proves pixels changed — waving the phone
      // at the ceiling passes it. When the orientation sensor actually reported
      // (requires the tap-to-start gesture — see the 'ready_to_scan' flow for
      // iOS permission), require a real turn: coverage = DISTINCT heading bins
      // visited × bin size (v3.5.40 — the old Σ|Δheading| sum let oscillation
      // and jitter inflate past the gate without turning). No sensor data →
      // skip this check rather than block on something we can't measure (falls
      // back to the motion check alone; the primary-side scene-diversity check
      // still covers the lazy-pan case).
      const sensorAvailable = scanHeadingCapturedRef.current;
      const coverageDeg     = scanHeadingBinsRef.current.size * SCAN_HEADING_BIN_DEG;
      const rotationPassed  = !sensorAvailable || coverageDeg >= SCAN_MIN_ROTATION_DEG;
      setScanRotationOk(sensorAvailable ? rotationPassed : null);

      const passed = motionPassed && rotationPassed;

      console.log(`[scan] motion samples=${motionSamples.length} avg=${(avgMotion*100).toFixed(1)}% threshold=${(SCAN_MOTION_THRESHOLD*100).toFixed(0)}% motionPass=${motionPassed} coverage=${coverageDeg}deg (${scanHeadingBinsRef.current.size} bins) sensor=${sensorAvailable} rotationPass=${rotationPassed}`);

      rec.onstop = async () => {
        // If motion or rotation coverage was insufficient, show retry message (don't upload yet)
        if (!passed) {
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
    setExamActive(false);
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
          <span className="build-tag" title={`Build: ${APP_BUILD_TAG}`}>{APP_VERSION}</span>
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

            {/* v3.5.31 — wait for a tap instead of starting immediately: iOS only
                grants the compass-sensor permission (used for the pan-rotation
                check) in response to a real user gesture, and there is none if
                the scan starts automatically from a remote socket event. */}
            {camState === 'active' && scanState === 'ready_to_scan' && (
              <section className="card card--center">
                <span style={{ fontSize: 28, marginBottom: 8 }}>🧭</span>
                <p><strong>Ready for your 360° room scan</strong></p>
                <p className="muted small">
                  Stand up and get ready to slowly turn in a full circle around the room.
                  Tap below when ready.
                </p>
                <button className="btn btn--primary" onClick={startScanInternal} style={{ marginTop: 12 }}>
                  Tap to begin scan
                </button>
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

            {/* Motion or rotation-coverage check failed */}
            {camState === 'active' && scanState === 'waiting' && (scanMotionOk === false || scanRotationOk === false) && (
              <section className="card card--err card--center">
                <span style={{ fontSize: 28, marginBottom: 8 }}>📍</span>
                {scanRotationOk === false ? (
                  <>
                    <p><strong>Full turn not completed</strong></p>
                    <p className="muted small">
                      Please turn slowly in a full circle around the room — waving the phone
                      or pointing it at the ceiling isn't enough.
                    </p>
                  </>
                ) : (
                  <>
                    <p><strong>Panning is not done</strong></p>
                    <p className="muted small">Slowly move the phone 360° around the room while scanning. Camera movement must be continuous.</p>
                  </>
                )}
                <button
                  className="btn btn--primary"
                  onClick={startScanInternal}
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
                    shown only when the angle is ok. All driven by SESSION_FACE_ALERT.
                    v3.5.36 — facing-phone is additionally gated on examActive: during
                    face-check the candidate is EXPECTED to glance at the phone (e.g.
                    reading this very screen), so it was a confusing false alarm there;
                    it only makes sense once the exam has actually started. */}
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
                ) : secHint === 'facing_phone' && examActive ? (
                  <div className="alert alert--warn" role="alert">
                    👀 Don't look at the secondary device — watch the primary screen and take the exam.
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
                {/* Looking-away is shown on the PRIMARY device only; the phone shows
                    just the direct-look "face the primary device" message. (v3.5.47) */}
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
