export const SocketEvents = {
  CONNECT: 'connect',
  DISCONNECT: 'disconnect',

  // Session / pairing
  SESSION_JOIN:       'session:join',
  SESSION_PAIRED:     'session:paired',
  SESSION_UNPAIRED:   'session:unpaired',
  SESSION_REPAIR:     'session:repair',
  SESSION_REPAIR_ACK: 'session:repairAck',
  SESSION_CLOSED:     'session:closed',      // server → both devices when terminated

  // WebRTC signaling
  RTC_OFFER:   'rtc:offer',
  RTC_ANSWER:  'rtc:answer',
  RTC_ICE:     'rtc:ice',
  // Secondary → primary: "my connection is broken, please re-offer with an ICE
  // restart". Only the offerer (primary) can initiate the restart, so the
  // phone signals instead of waiting helplessly. (v3.5.31)
  RTC_RESTART_REQUEST: 'rtc:restartRequest',

  // AI flags
  AI_FLAG: 'ai:flag',

  // Exam monitoring flags (counted per session, threshold = terminate)
  EXAM_FLAG:     'exam:flag',      // primary → server
  EXAM_FLAG_ACK: 'exam:flagAck',   // server → primary (returns current count)

  // Recording
  ROOM_SCAN_DONE:  'scan:done',
  RECORDING_CHUNK: 'rec:chunk',

  // Scan-gated flow
  SESSION_SCAN_REQUEST: 'session:scanRequest',
  SESSION_SCAN_OK:      'session:scanOk',
  SESSION_SCAN_ISSUES:  'session:scanIssues',
  SESSION_FACE_ALERT:   'session:faceAlert',
  // Phone pan-heading stream during the 360° scan (secondary → primary). Lets the
  // primary tag each room-camera screen detection with the angle it was seen at,
  // so a single laptop dwelled on isn't double-counted across frames. (v3.5.23)
  SESSION_SCAN_HEADING: 'session:scanHeading',

  // Looking-away alert (no limit / counter — pure real-time notification)
  SESSION_LOOKING_AWAY: 'session:lookingAway',

  // Room-camera pause: secondary tab backgrounded / screen locked during monitoring.
  // No limit / counter — pure real-time notification (mirrors SESSION_LOOKING_AWAY).
  SESSION_ROOM_PAUSED: 'session:roomPaused',

  // Phone-movement signal during the exam (secondary → primary), from the
  // orientation sensor. Complements the vision-based camera-angle check, which
  // can take several seconds to notice a reposition — the sensor is instant.
  // Advisory only: triggers an immediate vision re-check, never counted itself. (v3.5.34)
  SESSION_PHONE_MOVED: 'session:phoneMoved',

  // Phone health (secondary → primary + proctors): battery and network quality,
  // sent when they change. Advisory only — never counted.
  SESSION_DEVICE_STATUS: 'session:deviceStatus',
  SESSION_LIGHTING:      'session:lighting',

  // Health
  PING: 'health:ping',
  PONG: 'health:pong',
} as const;

export type SocketEventName = (typeof SocketEvents)[keyof typeof SocketEvents];
