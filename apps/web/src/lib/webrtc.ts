import { type Socket } from 'socket.io-client';
import { SocketEvents, type DeviceRole, type RtcAnswerPayload } from '@360/shared';

export function detectRole(): Extract<DeviceRole, 'primary' | 'secondary'> {
  const p = new URLSearchParams(window.location.search);
  if (p.get('sid') && p.get('tok')) return 'secondary';
  if (p.get('role') === 'secondary') return 'secondary';
  if (window.innerWidth <= 768) return 'secondary';
  if (window.matchMedia('(display-mode: standalone)').matches) return 'secondary';
  return 'primary';
}

export async function answerOffer(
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
