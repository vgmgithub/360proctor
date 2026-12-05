import { useEffect, type MutableRefObject, type RefObject } from 'react';
import { type Socket } from 'socket.io-client';
import {
  SocketEvents,
  type RtcOfferPayload, type RtcIcePayload, type RecordingChunkPayload,
} from '@360/shared';
import { RTC_CONFIG } from '../lib/constants.js';
import { startChunkedRecorder } from '../lib/media.js';
import type { RtcState } from '../lib/types.js';

export interface PrimaryWebRTCParams {
  webrtcActiveState: boolean;
  cleanupWebRTC: () => void;

  sessionIdRef: MutableRefObject<string | null>;
  socketRef: MutableRefObject<Socket | null>;
  pcRef: MutableRefObject<RTCPeerConnection | null>;
  localStreamRef: MutableRefObject<MediaStream | null>;
  recorderRef: MutableRefObject<MediaRecorder | null>;
  localVideoRef: RefObject<HTMLVideoElement>;
  remoteVideoRef: RefObject<HTMLVideoElement>;

  setRtcState: (v: RtcState) => void;
  setHasRemote: (v: boolean) => void;
}

// ── WebRTC: start when paired, stay alive through all active states ─────────
// Owns the primary's peer connection: getUserMedia, offer/answer/ICE, connection-
// state handling (with ICE-restart recovery on failure), and the chunked
// recording upload. Extracted verbatim from PrimaryView (v3.5.30) — refs are
// owned by the caller and passed by reference, so behaviour is unchanged.
export function usePrimaryWebRTC(p: PrimaryWebRTCParams): void {
  useEffect(() => {
    if (!p.webrtcActiveState) { p.cleanupWebRTC(); return; }
    let cancelled = false;
    (async () => {
      const sid = p.sessionIdRef.current;
      if (!sid) return;
      p.setRtcState('connecting');
      let localStream: MediaStream;
      try {
        localStream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 480 } }, audio: false,
        });
      } catch { localStream = new MediaStream(); }
      if (cancelled) { localStream.getTracks().forEach(t => t.stop()); return; }
      p.localStreamRef.current = localStream;
      if (p.localVideoRef.current && localStream.getTracks().length > 0)
        p.localVideoRef.current.srcObject = localStream;

      if (localStream.getTracks().length > 0) {
        p.recorderRef.current = startChunkedRecorder(localStream, async (chunk, index) => {
          p.socketRef.current?.emit(SocketEvents.RECORDING_CHUNK, {
            sessionId: sid, role: 'primary', chunkIndex: index, chunk, ts: Date.now(),
          } as RecordingChunkPayload);
        });
      }

      const pc = new RTCPeerConnection(RTC_CONFIG);
      p.pcRef.current = pc;
      localStream.getTracks().forEach(t => pc.addTrack(t, localStream));

      pc.onicecandidate = (e) => {
        if (e.candidate && p.socketRef.current)
          p.socketRef.current.emit(SocketEvents.RTC_ICE, { sessionId: sid, candidate: e.candidate.toJSON() } as RtcIcePayload);
      };
      pc.onconnectionstatechange = () => {
        const s = pc.connectionState;
        if (s === 'connected')    p.setRtcState('connected');
        if (s === 'connecting')   p.setRtcState('connecting');
        if (s === 'disconnected') p.setRtcState('connecting');
        if (s === 'failed') {
          p.setRtcState('failed');
          const currentSid = p.sessionIdRef.current;
          if (currentSid) {
            pc.createOffer({ iceRestart: true }).then(offer => {
              pc.setLocalDescription(offer);
              p.socketRef.current?.emit(SocketEvents.RTC_OFFER, {
                sessionId: currentSid, sdp: pc.localDescription!,
              } as RtcOfferPayload);
            }).catch(console.error);
          }
        }
      };
      pc.ontrack = (e) => {
        if (p.remoteVideoRef.current) p.remoteVideoRef.current.srcObject = e.streams[0];
        p.setHasRemote(true);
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

      p.socketRef.current?.emit(SocketEvents.RTC_OFFER, { sessionId: sid, sdp: pc.localDescription! } as RtcOfferPayload);
    })();
    return () => { cancelled = true; p.cleanupWebRTC(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.webrtcActiveState, p.cleanupWebRTC]);
}
