import { useEffect, type MutableRefObject, type RefObject, type Dispatch, type SetStateAction } from 'react';
import { type Socket } from 'socket.io-client';
import {
  SocketEvents,
  type SessionJoinPayload, type SessionPairedPayload, type SessionUnpairedPayload,
  type ScanHeadingPayload, type RtcAnswerPayload, type RtcIcePayload, type RtcOfferPayload,
  type RtcRestartRequestPayload, type PhoneMovedPayload, type DeviceStatusPayload, type LightingPayload,
  type ExamFlagAckPayload, type ExamFlagType, type RoomPausedPayload, type SessionClosedPayload,
} from '@360/shared';
import { createSocket } from '../socket.js';
import type { PrimaryState, FlagStatus, TimelineSnapshot, FlagSnapshot } from '../lib/types.js';
import { EXAM_FLAGS } from '@360/shared';
import { FLAG_CONFIG, ADVISORY_CONFIG, ANGLE_RECHECK_WINDOW_MS, LOW_BATTERY_PCT } from '../lib/constants.js';
import { captureVideoFrame } from '../lib/media.js';

export interface PrimarySocketParams {
  socketRef: MutableRefObject<Socket | null>;
  primaryTokenRef: MutableRefObject<string | null>;
  stateRef: MutableRefObject<PrimaryState>;
  pcRef: MutableRefObject<RTCPeerConnection | null>;
  sessionIdRef: MutableRefObject<string | null>;
  scanHeadingRef: MutableRefObject<number | null>;
  scanHeadingSeenRef: MutableRefObject<boolean>;
  terminatingFlagRef: MutableRefObject<ExamFlagType | null>;
  terminatingCountRef: MutableRefObject<number | null>;
  localVideoRef: RefObject<HTMLVideoElement>;
  remoteVideoRef: RefObject<HTMLVideoElement>;
  setFlagSnapshots: (updater: (prev: Partial<Record<ExamFlagType, FlagSnapshot[]>>) => Partial<Record<ExamFlagType, FlagSnapshot[]>>) => void;
  // Angle-check refs — reset on a phone-movement signal so the vision check
  // re-evaluates fresh instead of trusting samples from before the move. (v3.5.34)
  angleSamplesRef: MutableRefObject<boolean[]>;
  angleConfirmStartRef: MutableRefObject<number>;
  angleOkRef: MutableRefObject<boolean | null>;
  // v3.5.41 — the two pieces of state the v3.5.34 reset MISSED, which together
  // could make the re-check never actually land (see the handler below).
  lastAngleCheckRef: MutableRefObject<number>;
  angleGaveUpRef: MutableRefObject<boolean>;
  angleRecheckUntilRef: MutableRefObject<number>;

  setState: Dispatch<SetStateAction<PrimaryState>>;
  setFlagStatuses: (updater: (prev: Partial<Record<ExamFlagType, FlagStatus>>) => Partial<Record<ExamFlagType, FlagStatus>>) => void;
  setAngleOk: (v: boolean | null) => void;
  setAngleVerified: (v: boolean) => void;
  showAlert: (msg: string, durationMs?: number) => void;
  addAdvisorySnapshot: (snap: TimelineSnapshot) => void;
  // Debug panel (v3.5.35) — last sensor-triggered phone-movement event.
  setLastPhoneMoved: (v: { delta: number; ts: number } | null) => void;
}

// ── Socket setup ────────────────────────────────────────────────────────────
// Owns the primary's socket connection and every socket.on(...) registration:
// pairing lifecycle, scan-heading relay, WebRTC answer/ICE relay, exam-flag ACKs,
// room-camera-pause alerts, and server-initiated termination. Extracted verbatim
// from PrimaryView (v3.5.30) — refs are owned by the caller and passed by
// reference, so behaviour is identical to the inline version.
export function usePrimarySocket(p: PrimarySocketParams): void {
  useEffect(() => {
    const socket = createSocket('primary');
    p.socketRef.current = socket;

    socket.on('connect', () => {
      const token = p.primaryTokenRef.current;
      if (token) socket.emit(SocketEvents.SESSION_JOIN, { token } as SessionJoinPayload);
    });

    // Phone rejoin: if the phone drops after the room scan and comes back (same
    // token), resume where we were instead of making the candidate rescan.
    let resumeState: PrimaryState | null = null;
    socket.on(SocketEvents.SESSION_PAIRED, (_p: SessionPairedPayload) => {
      const cur = p.stateRef.current;
      if ((cur === 'frozen' || cur === 'waiting') && resumeState) {
        const target = resumeState;
        resumeState = null;
        p.setState(target);
        p.showAlert('🔁 Mobile reconnected — exam resumed', 5000);
        return;
      }
      p.setState(prev => prev === 'waiting' ? 'paired' : prev);
    });

    socket.on(SocketEvents.SESSION_UNPAIRED, (_p: SessionUnpairedPayload) => {
      const cur = p.stateRef.current;
      if (cur === 'front_cam' || cur === 'ready' || cur === 'exam') resumeState = cur;
      p.setState('frozen');
    });

    socket.on(SocketEvents.ROOM_SCAN_DONE, () => {
      if (p.stateRef.current === 'scanning') p.setState('processing');
    });

    // Pan-heading stream from the phone during the 360° scan (v3.5.23). Cache the
    // latest value so runScanDetection can tag each screen sighting with the angle
    // it was seen at; flag that real heading data is flowing so the cross-position
    // check runs (vs. falling back to single-frame detection only).
    socket.on(SocketEvents.SESSION_SCAN_HEADING, (payload: ScanHeadingPayload) => {
      if (p.stateRef.current !== 'scanning') return;
      p.scanHeadingRef.current = payload.heading;
      p.scanHeadingSeenRef.current = true;
    });

    socket.on(SocketEvents.RTC_ANSWER, async (payload: RtcAnswerPayload) => {
      if (!p.pcRef.current) return;
      try { await p.pcRef.current.setRemoteDescription(new RTCSessionDescription(payload.sdp)); }
      catch (err) { console.error('[primary] RTC answer:', err); }
    });

    socket.on(SocketEvents.RTC_ICE, async (payload: RtcIcePayload) => {
      if (!p.pcRef.current || !payload.candidate) return;
      try { await p.pcRef.current.addIceCandidate(new RTCIceCandidate(payload.candidate)); }
      catch { /* stale */ }
    });

    // ── Phone-initiated reconnect (v3.5.31) ──────────────────────────────────
    // Only the offerer (primary) can start a WebRTC ICE restart. If the
    // SECONDARY's connection breaks, it has no way to fix it by itself, so it
    // asks the primary to do so via this event. Same restart code the primary
    // already runs on its own connection failures (usePrimaryWebRTC.ts).
    socket.on(SocketEvents.RTC_RESTART_REQUEST, (_payload: RtcRestartRequestPayload) => {
      const pc  = p.pcRef.current;
      const sid = p.sessionIdRef.current;
      if (!pc || !sid) return;
      pc.createOffer({ iceRestart: true }).then(offer => {
        pc.setLocalDescription(offer);
        socket.emit(SocketEvents.RTC_OFFER, { sessionId: sid, sdp: pc.localDescription! } as RtcOfferPayload);
      }).catch(err => console.error('[primary] restart-request offer failed:', err));
    });

    // ── Exam flag acknowledgment ─────────────────────────────────────────────
    socket.on(SocketEvents.EXAM_FLAG_ACK, (payload: ExamFlagAckPayload) => {
      p.setFlagStatuses(prev => ({
        ...prev,
        [payload.flagType]: { count: payload.count, threshold: payload.threshold, remaining: payload.remaining },
      }));
      if (payload.remaining === 0) p.terminatingFlagRef.current = payload.flagType;
      // Phone-raised flag: keep evidence from the phone's video on the laptop too.
      if (payload.source === 'secondary') captureEvidence(payload.flagType);
      const cfg = FLAG_CONFIG[payload.flagType];
      p.showAlert(`${cfg.icon} ${cfg.label} — Warning ${payload.count}/${payload.threshold} · ${payload.remaining} remaining`);
    });

    // ── Room-camera pause: phone backgrounded / screen locked ────────────────
    // The room camera can go silently stale on a locked/backgrounded phone (WebRTC
    // often still reports "connected" while video is frozen). Surface it clearly
    // instead of letting the room go unmonitored with no signal. Advisory only —
    // does not count toward termination, same as looking-away.
    socket.on(SocketEvents.SESSION_ROOM_PAUSED, (payload: RoomPausedPayload) => {
      p.showAlert(
        payload.active
          ? '📴 Room camera paused — phone locked/backgrounded. Room is NOT being monitored.'
          : '✅ Room camera resumed',
        payload.active ? 15000 : 4000,
      );
    });

    // ── Phone-movement signal (v3.5.34, completed v3.5.41) ──────────────────
    // The phone's orientation sensor detected it was picked up / repositioned.
    // The vision-based camera-angle check keeps running regardless — this
    // invalidates ALL trust in the old placement and forces a genuinely fresh
    // re-validation (IMU trigger ⇒ "re-verifying", per the differential-angle
    // design). Advisory only: no counter, no termination.
    //
    // v3.5.41 root-cause fix — the v3.5.34 reset cleared the vote buffer and
    // nulled the verdict but left three things standing, so the promised
    // "immediate re-check" often never landed:
    //   1. lastAngleCheckRef — the pose sampler kept waiting out its 900 ms
    //      cadence before the FIRST fresh sample. Reset → next tick samples.
    //   2. angleGaveUpRef — if the candidate entered the exam via the 25 s
    //      same-angle give-up (unverified placement), the loop's verdict
    //      applier skips false verdicts while latched, and nothing can clear
    //      the latch mid-exam except a TRUE verdict. So after this handler
    //      nulled angleOk, a bad reposition produced verdicts that were never
    //      APPLIED: angleOk stayed null for the rest of the exam — no
    //      off-angle warning, no phone-side angleWarn. A physical move
    //      invalidates the old give-up (it was about a placement that no
    //      longer exists), so clear it — the fresh verdict must count. Safe:
    //      this event only fires mid-exam (phone gates on examActive,
    //      v3.5.37), the latch cannot re-set during the exam, and a false
    //      verdict there is advisory-only.
    //   3. angleVerified — kept claiming the OLD placement's "verified"
    //      status while the new one was unjudged. Same reset the loop's own
    //      fast-recovery path does; the next true verdict re-verifies.
    socket.on(SocketEvents.SESSION_PHONE_MOVED, (payload: PhoneMovedPayload) => {
      p.angleSamplesRef.current.length = 0;
      p.angleOkRef.current = null;
      p.setAngleOk(null);
      p.angleConfirmStartRef.current = Date.now();
      p.lastAngleCheckRef.current = 0;  // sample on the very next tick — no cadence wait (v3.5.41)
      p.angleGaveUpRef.current = false; // fresh verdicts must APPLY, not be swallowed by the latch (v3.5.41)
      p.setAngleVerified(false);        // old placement's verification is void after a physical move (v3.5.41)
      p.angleRecheckUntilRef.current = Date.now() + ANGLE_RECHECK_WINDOW_MS; // unfreeze the mid-exam angle check
      p.showAlert('📳 Phone position changed — rechecking camera angle…', 6000);
      const frame = p.localVideoRef.current ? captureVideoFrame(p.localVideoRef.current) : null;
      if (frame) {
        p.addAdvisorySnapshot({
          ts: Date.now(), frame, source: 'secondary', kind: 'advisory',
          label: ADVISORY_CONFIG.phone_moved.label, icon: ADVISORY_CONFIG.phone_moved.icon,
        });
      }
      p.setLastPhoneMoved({ delta: payload.headingDelta, ts: Date.now() });
      console.log(`[primary] phone moved — headingDelta=${payload.headingDelta.toFixed(0)}°`);
    });

    // ── Phone health: warn only on a change for the worse (or its recovery) ──
    let lastDeviceStatus: DeviceStatusPayload | null = null;
    socket.on(SocketEvents.SESSION_DEVICE_STATUS, (payload: DeviceStatusPayload) => {
      const prev = lastDeviceStatus;
      lastDeviceStatus = payload;
      const low     = payload.batteryPct <= LOW_BATTERY_PCT && !payload.charging;
      const wasLow  = !!prev && prev.batteryPct <= LOW_BATTERY_PCT && !prev.charging;
      if (low && (!wasLow || Math.floor(payload.batteryPct / 5) < Math.floor(prev!.batteryPct / 5))) {
        p.showAlert(`🔋 Phone battery ${payload.batteryPct}% — plug in the phone charger`, 10000);
      } else if (!low && wasLow) {
        p.showAlert(payload.charging ? '🔌 Phone is charging' : `🔋 Phone battery ${payload.batteryPct}%`, 4000);
      }
      if (payload.network === 'weak' && prev?.network !== 'weak') {
        p.showAlert('📶 Phone network is weak — the room video may freeze. Move the phone closer to Wi-Fi.', 10000);
      } else if (payload.network === 'good' && prev && prev.network !== 'good') {
        p.showAlert('✅ Phone network recovered', 4000);
      }
    });

    // ── Low light on the phone camera ───────────────────────────────────────
    socket.on(SocketEvents.SESSION_LIGHTING, (payload: LightingPayload) => {
      p.showAlert(payload.dark
        ? '💡 The room is too dark for the phone camera — please sit in a well-lit place or turn on a light.'
        : '✅ Room lighting is OK now', payload.dark ? 12000 : 4000);
    });

    // ── Session terminated by server ─────────────────────────────────────────
    // Terminated at the flag limit: always record WHICH flag ended it, and make
    // sure there is at least one snapshot to show on the terminated screen.
    socket.on(SocketEvents.SESSION_CLOSED, (payload: SessionClosedPayload) => {
      if (payload.flagType) {
        p.terminatingFlagRef.current = payload.flagType;
        p.terminatingCountRef.current = payload.flagCount ?? null;
        captureEvidence(payload.flagType, true);
      }
      p.setState('terminated');
    });

    function captureEvidence(flagType: ExamFlagType, onlyIfNone = false) {
      const def = EXAM_FLAGS.find(f => f.type === flagType);
      const fromPhone = !!def && !(def.raisedBy as readonly string[]).includes('primary');
      const video = (fromPhone ? p.remoteVideoRef.current : p.localVideoRef.current)
        ?? p.remoteVideoRef.current ?? p.localVideoRef.current;
      const frame = video ? captureVideoFrame(video) : null;
      if (!frame) return;
      const ts = Date.now();
      p.setFlagSnapshots(prev => {
        const snaps = prev[flagType] ?? [];
        if (onlyIfNone && snaps.length > 0) return prev;
        return { ...prev, [flagType]: [...snaps, { ts, frame, source: fromPhone ? 'secondary' : 'primary' }].slice(-8) };
      });
    }

    return () => { socket.removeAllListeners(); socket.disconnect(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
