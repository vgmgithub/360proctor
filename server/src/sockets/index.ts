import type { Server as SocketIOServer, Socket } from 'socket.io';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Always resolve to <project-root>/recordings/ regardless of cwd
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REC_DIR = path.resolve(__dirname, '../../../recordings');

// Ensure recordings root exists at startup (async, non-blocking)
fsPromises.mkdir(REC_DIR, { recursive: true }).catch(() => {});

import {
  SocketEvents,
  type DeviceRole,
  type HealthPingPayload,
  type HealthPongPayload,
  type SessionJoinPayload,
  type SessionPairedPayload,
  type SessionUnpairedPayload,
  type RepairPayload,
  type AiFlagPayload,
  type RecordingChunkPayload,
  type RoomScanPayload,
  type ScanRequestPayload,
  type ScanOkPayload,
  type ScanIssuesPayload,
  type FaceAlertPayload,
  type ExamFlagPayload,
  type ExamFlagAckPayload,
  type SessionClosedPayload,
  type LookingAwayPayload,
  type ScanHeadingPayload,
  type RoomPausedPayload,
  type PhoneMovedPayload,
  type DeviceStatusPayload, type LightingPayload,
} from '@360/shared';
import { verifyToken } from '../lib/token.js';
import { verifyIntegrity } from '../lib/integrity.js';
import { Session, Device, Pairing, SessionEvent, SessionFlag } from '../db/models/index.js';

type RegisteredRole = Extract<DeviceRole, 'primary' | 'secondary'>;

// Socket.IO delivers binary as Buffer on the server side; override the shared types.
type RoomScanServer       = Omit<RoomScanPayload,      'blob'>  & { blob:  Buffer };
type RecordingChunkServer = Omit<RecordingChunkPayload, 'chunk'> & { chunk: Buffer };

// ─── Semver helper (no dependency — only used for min-version gate) ──────────

function semverLt(a: string, b: string): boolean {
  const pa = a.replace(/[^0-9.]/g, '').split('.').map(Number);
  const pb = b.replace(/[^0-9.]/g, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const na = pa[i] ?? 0, nb = pb[i] ?? 0;
    if (na < nb) return true;
    if (na > nb) return false;
  }
  return false;
}

// ─── Write-stream pool ────────────────────────────────────────────────────────
// Keeps one fs.WriteStream open per (sessionId, role) — never blocks the event loop.
// All chunks for a session are appended to a single file:
//   recordings/{sessionId}/primary.webm
//   recordings/{sessionId}/secondary.webm
// The resulting file is a valid, seekable WebM (multi-cluster) playable directly
// in <video> with the HTTP 206 range handler in routes/recordings.ts.
// ─────────────────────────────────────────────────────────────────────────────

const writeStreams = new Map<string, Map<string, fs.WriteStream>>();

function getOrCreateStream(sessionId: string, role: string): fs.WriteStream {
  if (!writeStreams.has(sessionId)) writeStreams.set(sessionId, new Map());
  const sessionMap = writeStreams.get(sessionId)!;
  if (!sessionMap.has(role)) {
    const dir = path.join(REC_DIR, sessionId);
    // mkdirSync is called exactly once per session — negligible cost (~0.1 ms)
    fs.mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, `${role}.webm`);
    const stream   = fs.createWriteStream(filePath, { flags: 'a' });
    stream.on('error', err => console.error(`[rec] stream error session=${sessionId} role=${role}`, err));
    sessionMap.set(role, stream);
  }
  return sessionMap.get(role)!;
}

function closeStream(sessionId: string, role: string): void {
  const sessionMap = writeStreams.get(sessionId);
  if (!sessionMap) return;
  const stream = sessionMap.get(role);
  if (stream) { stream.end(); sessionMap.delete(role); }
  if (sessionMap.size === 0) writeStreams.delete(sessionId);
}

// ─── Disconnect grace-period timers ──────────────────────────────────────────
// When the secondary disconnects, don't freeze the primary immediately.
// Give the mobile UNPAIR_GRACE_MS to reconnect (brief network blip, screen
// lock, cellular handoff). If it pairs again before the timer fires, cancel
// silently. Only freeze the primary if the phone genuinely stays gone.
const UNPAIR_GRACE_MS = 12_000;
const pendingUnpairTimers = new Map<string, ReturnType<typeof setTimeout>>();

// ─── Session helpers ──────────────────────────────────────────────────────────

async function tryPair(io: SocketIOServer, sessionId: string): Promise<void> {
  // In cluster mode, io.sockets.adapter.rooms is worker-local only —
  // primary may be on worker 1, secondary on worker 2, so in-memory room
  // queries never see both. Use the DB as the source of truth instead.
  const [primary, secondary] = await Promise.all([
    Device.findOne({
      where: { sessionId, role: 'primary',   disconnectedAt: null },
      order: [['createdAt', 'DESC']],
    }),
    Device.findOne({
      where: { sessionId, role: 'secondary', disconnectedAt: null },
      order: [['createdAt', 'DESC']],
    }),
  ]);

  if (!primary || !secondary) return;

  await Pairing.update({ unpairedAt: new Date() }, { where: { sessionId, unpairedAt: null } });
  await Pairing.create({
    sessionId,
    primarySocketId:   primary.socketId,
    secondarySocketId: secondary.socketId,
  });
  await Session.update({ status: 'active' }, { where: { id: sessionId } });
  await SessionEvent.create({
    sessionId,
    eventType: 'paired',
    payload: {
      primarySocketId:   primary.socketId,
      secondarySocketId: secondary.socketId,
    },
  });

  const payload: SessionPairedPayload = { sessionId, pairedAt: Date.now() };
  // io.to() is relayed across all workers by the cluster adapter + setupWorker
  io.to(`session:${sessionId}`).emit(SocketEvents.SESSION_PAIRED, payload);
  io.to('proctors').emit(SocketEvents.SESSION_PAIRED, payload);
  console.log(`[socket] PAIRED session=${sessionId}`);
}

// ─── Main handler registration ────────────────────────────────────────────────

export function registerSocketHandlers(io: SocketIOServer): void {
  io.on('connection', (socket: Socket) => {
    const role = (socket.handshake.auth?.role ?? 'unknown') as DeviceRole | 'unknown';
    console.log(`[socket] +connect id=${socket.id} role=${role}`);

    if (role === 'proctor') {
      socket.join('proctors');
      console.log(`[socket] proctor joined id=${socket.id}`);
    }

    // ── Health ──────────────────────────────────────────────────────────────
    socket.on(SocketEvents.PING, (payload: HealthPingPayload) => {
      const response: HealthPongPayload = { serverTs: Date.now(), echoedFrom: payload.from };
      socket.emit(SocketEvents.PONG, response);
    });

    // ── Session join ────────────────────────────────────────────────────────
    socket.on(SocketEvents.SESSION_JOIN, async (payload: SessionJoinPayload & {
      clientType?: string;
      appVersion?: string;
      integrityToken?: string;
    }) => {
      try {
        // Phase 5 — min-version gate for Android clients
        const MIN_ANDROID_VERSION = process.env.MIN_ANDROID_VERSION ?? '0.5.0';
        if (payload.clientType === 'android' && payload.appVersion) {
          if (semverLt(payload.appVersion, MIN_ANDROID_VERSION)) {
            socket.emit('session:error', { message: 'App update required', code: 'MIN_VERSION' });
            socket.disconnect();
            return;
          }
        }

        // Phase 5 — optional Play Integrity verification
        if (payload.clientType === 'android' && payload.integrityToken) {
          const verdict = await verifyIntegrity(payload.integrityToken);
          if (!verdict.ok) {
            console.warn(`[socket] integrity failed session=${payload.token} verdict=${verdict.reason}`);
            // Log but do not hard-block — pilot builds may not be on Play yet
          }
        }

        const { sessionId, role: tokenRole } = verifyToken(payload.token);

        socket.data.sessionId = sessionId;
        socket.data.role      = tokenRole as RegisteredRole;

        await socket.join(`session:${sessionId}`);
        await Device.create({ sessionId, role: tokenRole, socketId: socket.id });
        await SessionEvent.create({
          sessionId,
          eventType: 'device_joined',
          payload: { role: tokenRole, socketId: socket.id },
        });

        console.log(`[socket] session:join session=${sessionId} role=${tokenRole}`);

        // Cancel any pending "freeze primary" timer — secondary reconnected in time.
        if (tokenRole === 'secondary') {
          const t = pendingUnpairTimers.get(sessionId);
          if (t) {
            clearTimeout(t);
            pendingUnpairTimers.delete(sessionId);
            console.log(`[socket] secondary reconnected session=${sessionId} — grace timer cancelled`);
          }
        }

        await tryPair(io, sessionId);
      } catch (err) {
        console.error('[socket] session:join failed:', err);
        socket.emit('session:error', { message: err instanceof Error ? err.message : 'Join failed' });
      }
    });

    // ── Re-pair reason ──────────────────────────────────────────────────────
    socket.on(SocketEvents.SESSION_REPAIR, async (payload: RepairPayload) => {
      try {
        await SessionEvent.create({
          sessionId: payload.sessionId,
          eventType: 'repair_requested',
          payload: { reason: payload.reason, notes: payload.notes ?? null },
        });
        socket.emit(SocketEvents.SESSION_REPAIR_ACK, {});
        console.log(`[socket] repair session=${payload.sessionId} reason=${payload.reason}`);
      } catch (err) {
        console.error('[socket] repair event failed:', err);
      }
    });

    // ── WebRTC signaling relay (pure relay — video never touches server) ────
    socket.on(SocketEvents.RTC_OFFER,  (p: { sessionId: string }) => socket.to(`session:${p.sessionId}`).emit(SocketEvents.RTC_OFFER,  p));
    socket.on(SocketEvents.RTC_ANSWER, (p: { sessionId: string }) => socket.to(`session:${p.sessionId}`).emit(SocketEvents.RTC_ANSWER, p));
    socket.on(SocketEvents.RTC_ICE,    (p: { sessionId: string }) => socket.to(`session:${p.sessionId}`).emit(SocketEvents.RTC_ICE,    p));
    socket.on(SocketEvents.RTC_RESTART_REQUEST, (p: { sessionId: string }) => socket.to(`session:${p.sessionId}`).emit(SocketEvents.RTC_RESTART_REQUEST, p));

    // ── AI flags ────────────────────────────────────────────────────────────
    socket.on(SocketEvents.AI_FLAG, async (payload: AiFlagPayload) => {
      await SessionEvent.create({
        sessionId: payload.sessionId,
        eventType: 'ai_flag',
        payload: payload as unknown as Record<string, unknown>,
      }).catch(err => console.error('[socket] ai_flag persist failed:', err));
      io.to(`session:${payload.sessionId}`).emit(SocketEvents.AI_FLAG, payload);
      io.to('proctors').emit(SocketEvents.AI_FLAG, payload);
      console.log(`[ai] flag session=${payload.sessionId} source=${payload.source} label=${payload.label} conf=${payload.confidence}`);
    });

    // ── Scan-gated flow relay ───────────────────────────────────────────────
    socket.on(SocketEvents.SESSION_SCAN_REQUEST, (p: ScanRequestPayload) => {
      socket.to(`session:${p.sessionId}`).emit(SocketEvents.SESSION_SCAN_REQUEST, p);
      console.log(`[socket] scan:request session=${p.sessionId}`);
    });

    socket.on(SocketEvents.SESSION_SCAN_OK, (p: ScanOkPayload) => {
      socket.to(`session:${p.sessionId}`).emit(SocketEvents.SESSION_SCAN_OK, p);
      io.to('proctors').emit(SocketEvents.SESSION_SCAN_OK, p);
      console.log(`[socket] scan:ok session=${p.sessionId}`);
    });

    socket.on(SocketEvents.SESSION_SCAN_ISSUES, (p: ScanIssuesPayload) => {
      socket.to(`session:${p.sessionId}`).emit(SocketEvents.SESSION_SCAN_ISSUES, p);
      io.to('proctors').emit(SocketEvents.SESSION_SCAN_ISSUES, p);
      console.log(`[socket] scan:issues session=${p.sessionId} count=${p.issues.length}`);
    });

    socket.on(SocketEvents.SESSION_FACE_ALERT, (p: FaceAlertPayload) => {
      socket.to(`session:${p.sessionId}`).emit(SocketEvents.SESSION_FACE_ALERT, p);
      io.to('proctors').emit(SocketEvents.SESSION_FACE_ALERT, p);
    });

    // Pan-heading stream during the 360° scan — relay phone → primary only (high
    // frequency, no proctor fan-out, no logging to avoid console spam). (v3.5.23)
    socket.on(SocketEvents.SESSION_SCAN_HEADING, (p: ScanHeadingPayload) => {
      socket.to(`session:${p.sessionId}`).emit(SocketEvents.SESSION_SCAN_HEADING, p);
    });

    // ── Looking-away alert (no counter — relay to session + proctors) ───────
    socket.on(SocketEvents.SESSION_LOOKING_AWAY, (p: LookingAwayPayload) => {
      io.to(`session:${p.sessionId}`).emit(SocketEvents.SESSION_LOOKING_AWAY, p);
      io.to('proctors').emit(SocketEvents.SESSION_LOOKING_AWAY, p);
    });

    // ── Room-camera pause (no counter — relay to session + proctors) ────────
    socket.on(SocketEvents.SESSION_ROOM_PAUSED, (p: RoomPausedPayload) => {
      io.to(`session:${p.sessionId}`).emit(SocketEvents.SESSION_ROOM_PAUSED, p);
      io.to('proctors').emit(SocketEvents.SESSION_ROOM_PAUSED, p);
    });

    // ── Phone-movement signal (no counter — relay to session + proctors) ────
    socket.on(SocketEvents.SESSION_PHONE_MOVED, (p: PhoneMovedPayload) => {
      io.to(`session:${p.sessionId}`).emit(SocketEvents.SESSION_PHONE_MOVED, p);
      io.to('proctors').emit(SocketEvents.SESSION_PHONE_MOVED, p);
    });

    // ── Phone health: battery + network (advisory; logged for the timeline) ──
    // The phone only sends this when something changes, so logging each one
    // keeps the event table small.
    socket.on(SocketEvents.SESSION_DEVICE_STATUS, (p: DeviceStatusPayload) => {
      socket.to(`session:${p.sessionId}`).emit(SocketEvents.SESSION_DEVICE_STATUS, p);
      io.to('proctors').emit(SocketEvents.SESSION_DEVICE_STATUS, p);
      SessionEvent.create({
        sessionId: p.sessionId,
        eventType: 'device_status',
        payload:   { batteryPct: p.batteryPct, charging: p.charging, network: p.network },
      }).catch(() => {});
    });

    // ── Low light: relay to the other device + proctors, keep in the log ──
    socket.on(SocketEvents.SESSION_LIGHTING, (p: LightingPayload) => {
      socket.to(`session:${p.sessionId}`).emit(SocketEvents.SESSION_LIGHTING, p);
      io.to('proctors').emit(SocketEvents.SESSION_LIGHTING, p);
      SessionEvent.create({
        sessionId: p.sessionId, eventType: 'lighting',
        payload: { source: p.source, dark: p.dark, luma: p.luma },
      }).catch(() => {});
    });

    // ── Room scan blob ──────────────────────────────────────────────────────
    // PWA secondary sends a WebM blob; Android secondary sends JSON evidence (no blob).
    socket.on(SocketEvents.ROOM_SCAN_DONE, async (payload: RoomScanServer & { via?: string; issues?: unknown }) => {
      try {
        const dir = path.join(REC_DIR, payload.sessionId);
        await fsPromises.mkdir(dir, { recursive: true });

        if (payload.via === 'android') {
          // Android path: save JSON evidence instead of a WebM blob
          await fsPromises.writeFile(
            path.join(dir, 'scan-android.json'),
            JSON.stringify(payload, null, 2),
          );
          console.log(`[rec] android scan saved via socket session=${payload.sessionId}`);
          await SessionEvent.create({
            sessionId: payload.sessionId,
            eventType: 'room_scan_complete',
            payload: { via: 'android' },
          }).catch(() => {});
        } else {
          await fsPromises.writeFile(path.join(dir, 'scan.webm'), payload.blob);
          console.log(`[rec] scan saved session=${payload.sessionId} size=${payload.blob.byteLength}b`);
          await SessionEvent.create({
            sessionId: payload.sessionId,
            eventType: 'room_scan_complete',
            payload: { sizeBytes: payload.blob.byteLength },
          }).catch(() => {});
        }

        socket.to(`session:${payload.sessionId}`).emit(SocketEvents.ROOM_SCAN_DONE, { sessionId: payload.sessionId });
        io.to('proctors').emit(SocketEvents.ROOM_SCAN_DONE, { sessionId: payload.sessionId });
      } catch (err) {
        console.error('[rec] scan save failed:', err);
      }
    });

    // ── Exam flag counting ──────────────────────────────────────────────────
    // Primary emits EXAM_FLAG when a violation is detected after Take Exam.
    // Server increments the per-flag counter in session_flags table.
    // If count reaches threshold → emit SESSION_CLOSED to terminate the session.
    socket.on(SocketEvents.EXAM_FLAG, async (payload: ExamFlagPayload) => {
      try {
        const defaultThreshold = payload.threshold ?? 5;

        // Upsert: create row on first flag, increment on subsequent ones
        const [flag, created] = await SessionFlag.findOrCreate({
          where: { sessionId: payload.sessionId, flagType: payload.flagType },
          defaults: {
            sessionId: payload.sessionId,
            flagType:  payload.flagType,
            count:     0,
            threshold: defaultThreshold,
          },
        });

        // increment() runs an atomic SQL UPDATE — safe under concurrent requests
        await flag.increment('count');
        await flag.reload();

        const ack: ExamFlagAckPayload = {
          sessionId: payload.sessionId,
          source:    payload.source,
          flagType:  payload.flagType,
          count:     flag.count,
          threshold: flag.threshold,
          remaining: Math.max(0, flag.threshold - flag.count),
        };

        // Send the count to BOTH devices, so the laptop also counts (and
        // snapshots) flags the phone raised — "Warning 3/5".
        io.to(`session:${payload.sessionId}`).emit(SocketEvents.EXAM_FLAG_ACK, ack);

        // Forward to proctor dashboard
        io.to('proctors').emit(SocketEvents.EXAM_FLAG_ACK, ack);

        await SessionEvent.create({
          sessionId: payload.sessionId,
          eventType: 'exam_flag',
          payload:   { ...payload, count: flag.count },
        }).catch(() => {});

        console.log(`[exam] flag session=${payload.sessionId} type=${payload.flagType} count=${flag.count}/${flag.threshold}`);

        // ── Threshold reached → terminate session ──────────────────────────
        if (flag.count >= flag.threshold) {
          const closed: SessionClosedPayload = {
            sessionId: payload.sessionId,
            reason:    'flag_limit_reached',
            flagType:  payload.flagType,
            flagCount: flag.count,
          };

          // Notify every device in the session + proctors
          io.to(`session:${payload.sessionId}`).emit(SocketEvents.SESSION_CLOSED, closed);
          io.to('proctors').emit(SocketEvents.SESSION_CLOSED, closed);

          await Session.update(
            { status: 'ended' },
            { where: { id: payload.sessionId } },
          ).catch(() => {});

          await SessionEvent.create({
            sessionId: payload.sessionId,
            eventType: 'session_terminated',
            payload:   closed as unknown as Record<string, unknown>,
          }).catch(() => {});

          console.log(`[exam] SESSION TERMINATED session=${payload.sessionId} flag=${payload.flagType} count=${flag.count}`);
        }
      } catch (err) {
        console.error('[socket] exam:flag failed:', err);
      }
    });

    // ── Recording chunks ────────────────────────────────────────────────────
    // Each chunk is appended to a single file per role:
    //   primary.webm   — desktop (primary device) continuous recording
    //   secondary.webm — mobile (secondary device) continuous recording
    //
    // Using fs.WriteStream (async, non-blocking) — never stalls the event loop.
    // The resulting file is a valid seekable WebM playable directly in <video>.
    socket.on(SocketEvents.RECORDING_CHUNK, (payload: RecordingChunkServer) => {
      // Trust the AUTHENTICATED session/role from SESSION_JOIN, not the client-
      // supplied payload fields — payload.sessionId went straight into a file path
      // (path.join(REC_DIR, sessionId)) with no check, which is a path-traversal
      // risk and lets any socket write into any session's recording. (v3.5.29)
      if (socket.data.sessionId !== payload.sessionId || socket.data.role !== payload.role) {
        console.error(`[rec] chunk rejected: socket not authorized for session=${payload.sessionId} role=${payload.role}`);
        return;
      }
      try {
        const stream = getOrCreateStream(socket.data.sessionId, socket.data.role);
        stream.write(payload.chunk);
        // No console.log — fires too frequently at scale (20+/sec per 100 users)
      } catch (err) {
        console.error('[rec] chunk write failed:', err);
      }
    });

    // ── Disconnect ──────────────────────────────────────────────────────────
    socket.on('disconnect', async (reason) => {
      console.log(`[socket] -disconnect id=${socket.id} reason=${reason}`);

      const sessionId  = socket.data.sessionId as string | undefined;
      const socketRole = socket.data.role as RegisteredRole | undefined;

      // Close write stream for this role (flush buffer to disk)
      if (sessionId && socketRole) closeStream(sessionId, socketRole);

      if (!sessionId || socketRole !== 'secondary') return;

      await Device.update(
        { disconnectedAt: new Date() },
        { where: { socketId: socket.id } },
      ).catch(() => {});

      await Pairing.update(
        { unpairedAt: new Date(), unpairReason: 'disconnect' },
        { where: { sessionId, unpairedAt: null } },
      ).catch(() => {});

      await SessionEvent.create({
        sessionId,
        eventType: 'secondary_disconnected',
        payload: { socketId: socket.id, reason },
      }).catch(() => {});

      console.log(`[socket] secondary disconnected session=${sessionId} reason=${reason} — grace ${UNPAIR_GRACE_MS}ms`);

      // Cancel any existing grace timer for this session (rapid reconnect/drop cycle)
      const existing = pendingUnpairTimers.get(sessionId);
      if (existing) clearTimeout(existing);

      // Defer freezing the primary — phone may reconnect automatically
      const graceTimer = setTimeout(() => {
        pendingUnpairTimers.delete(sessionId);
        const room = io.sockets.adapter.rooms.get(`session:${sessionId}`);
        if (room) {
          for (const sid of room) {
            const s = io.sockets.sockets.get(sid);
            if (s?.data.role === 'primary') {
              const up: SessionUnpairedPayload = { sessionId, reason: 'disconnect' };
              s.emit(SocketEvents.SESSION_UNPAIRED, up);
              io.to('proctors').emit(SocketEvents.SESSION_UNPAIRED, up);
              break;
            }
          }
        }
        console.log(`[socket] UNPAIRED session=${sessionId} (secondary did not reconnect within ${UNPAIR_GRACE_MS}ms)`);
      }, UNPAIR_GRACE_MS);

      pendingUnpairTimers.set(sessionId, graceTimer);
    });
  });
}
