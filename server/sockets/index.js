import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Always resolve to <project-root>/recordings/ regardless of cwd
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REC_DIR = path.resolve(__dirname, '../../../recordings');
// Ensure recordings root exists at startup (async, non-blocking)
fsPromises.mkdir(REC_DIR, { recursive: true }).catch(() => { });
import { SocketEvents, } from '@360/shared';
import { verifyToken } from '../lib/token.js';
import { Session, Device, Pairing, SessionEvent, SessionFlag } from '../db/models/index.js';
// ─── Write-stream pool ────────────────────────────────────────────────────────
// Keeps one fs.WriteStream open per (sessionId, role) — never blocks the event loop.
// All chunks for a session are appended to a single file:
//   recordings/{sessionId}/primary.webm
//   recordings/{sessionId}/secondary.webm
// The resulting file is a valid, seekable WebM (multi-cluster) playable directly
// in <video> with the HTTP 206 range handler in routes/recordings.ts.
// ─────────────────────────────────────────────────────────────────────────────
const writeStreams = new Map();
function getOrCreateStream(sessionId, role) {
    if (!writeStreams.has(sessionId))
        writeStreams.set(sessionId, new Map());
    const sessionMap = writeStreams.get(sessionId);
    if (!sessionMap.has(role)) {
        const dir = path.join(REC_DIR, sessionId);
        // mkdirSync is called exactly once per session — negligible cost (~0.1 ms)
        fs.mkdirSync(dir, { recursive: true });
        const filePath = path.join(dir, `${role}.webm`);
        const stream = fs.createWriteStream(filePath, { flags: 'a' });
        stream.on('error', err => console.error(`[rec] stream error session=${sessionId} role=${role}`, err));
        sessionMap.set(role, stream);
    }
    return sessionMap.get(role);
}
function closeStream(sessionId, role) {
    const sessionMap = writeStreams.get(sessionId);
    if (!sessionMap)
        return;
    const stream = sessionMap.get(role);
    if (stream) {
        stream.end();
        sessionMap.delete(role);
    }
    if (sessionMap.size === 0)
        writeStreams.delete(sessionId);
}
// ─── Session helpers ──────────────────────────────────────────────────────────
async function tryPair(io, sessionId) {
    // In cluster mode, io.sockets.adapter.rooms is worker-local only —
    // primary may be on worker 1, secondary on worker 2, so in-memory room
    // queries never see both. Use the DB as the source of truth instead.
    const [primary, secondary] = await Promise.all([
        Device.findOne({
            where: { sessionId, role: 'primary', disconnectedAt: null },
            order: [['createdAt', 'DESC']],
        }),
        Device.findOne({
            where: { sessionId, role: 'secondary', disconnectedAt: null },
            order: [['createdAt', 'DESC']],
        }),
    ]);
    if (!primary || !secondary)
        return;
    await Pairing.update({ unpairedAt: new Date() }, { where: { sessionId, unpairedAt: null } });
    await Pairing.create({
        sessionId,
        primarySocketId: primary.socketId,
        secondarySocketId: secondary.socketId,
    });
    await Session.update({ status: 'active' }, { where: { id: sessionId } });
    await SessionEvent.create({
        sessionId,
        eventType: 'paired',
        payload: JSON.stringify({
            primarySocketId: primary.socketId,
            secondarySocketId: secondary.socketId,
        }),
    });
    const payload = { sessionId, pairedAt: Date.now() };
    // io.to() is relayed across all workers by the cluster adapter + setupWorker
    io.to(`session:${sessionId}`).emit(SocketEvents.SESSION_PAIRED, payload);
    io.to('proctors').emit(SocketEvents.SESSION_PAIRED, payload);
    console.log(`[socket] PAIRED session=${sessionId}`);
}
// ─── Main handler registration ────────────────────────────────────────────────
export function registerSocketHandlers(io) {
    io.on('connection', (socket) => {
        const role = (socket.handshake.auth?.role ?? 'unknown');
        console.log(`[socket] +connect id=${socket.id} role=${role}`);
        if (role === 'proctor') {
            socket.join('proctors');
            console.log(`[socket] proctor joined id=${socket.id}`);
        }
        // ── Health ──────────────────────────────────────────────────────────────
        socket.on(SocketEvents.PING, (payload) => {
            const response = { serverTs: Date.now(), echoedFrom: payload.from };
            socket.emit(SocketEvents.PONG, response);
        });
        // ── Session join ────────────────────────────────────────────────────────
        socket.on(SocketEvents.SESSION_JOIN, async (payload) => {
            try {
                const { sessionId, role: tokenRole } = verifyToken(payload.token);
                socket.data.sessionId = sessionId;
                socket.data.role = tokenRole;
                await socket.join(`session:${sessionId}`);
                await Device.create({ sessionId, role: tokenRole, socketId: socket.id });
                await SessionEvent.create({
                    sessionId,
                    eventType: 'device_joined',
                    payload: JSON.stringify({ role: tokenRole, socketId: socket.id }),
                });
                console.log(`[socket] session:join session=${sessionId} role=${tokenRole}`);
                await tryPair(io, sessionId);
            }
            catch (err) {
                console.error('[socket] session:join failed:', err);
                socket.emit('session:error', { message: err instanceof Error ? err.message : 'Join failed' });
            }
        });
        // ── Re-pair reason ──────────────────────────────────────────────────────
        socket.on(SocketEvents.SESSION_REPAIR, async (payload) => {
            try {
                await SessionEvent.create({
                    sessionId: payload.sessionId,
                    eventType: 'repair_requested',
                    payload: JSON.stringify({ reason: payload.reason, notes: payload.notes ?? null }),
                });
                socket.emit(SocketEvents.SESSION_REPAIR_ACK, {});
                console.log(`[socket] repair session=${payload.sessionId} reason=${payload.reason}`);
            }
            catch (err) {
                console.error('[socket] repair event failed:', err);
            }
        });
        // ── WebRTC signaling relay (pure relay — video never touches server) ────
        socket.on(SocketEvents.RTC_OFFER, (p) => socket.to(`session:${p.sessionId}`).emit(SocketEvents.RTC_OFFER, p));
        socket.on(SocketEvents.RTC_ANSWER, (p) => socket.to(`session:${p.sessionId}`).emit(SocketEvents.RTC_ANSWER, p));
        socket.on(SocketEvents.RTC_ICE, (p) => socket.to(`session:${p.sessionId}`).emit(SocketEvents.RTC_ICE, p));
        // ── AI flags ────────────────────────────────────────────────────────────
        socket.on(SocketEvents.AI_FLAG, async (payload) => {
            await SessionEvent.create({
                sessionId: payload.sessionId,
                eventType: 'ai_flag',
                payload: JSON.stringify(payload),
            }).catch(err => console.error('[socket] ai_flag persist failed:', err));
            io.to(`session:${payload.sessionId}`).emit(SocketEvents.AI_FLAG, payload);
            io.to('proctors').emit(SocketEvents.AI_FLAG, payload);
            console.log(`[ai] flag session=${payload.sessionId} source=${payload.source} label=${payload.label} conf=${payload.confidence}`);
        });
        // ── Scan-gated flow relay ───────────────────────────────────────────────
        socket.on(SocketEvents.SESSION_SCAN_REQUEST, (p) => {
            socket.to(`session:${p.sessionId}`).emit(SocketEvents.SESSION_SCAN_REQUEST, p);
            console.log(`[socket] scan:request session=${p.sessionId}`);
        });
        socket.on(SocketEvents.SESSION_SCAN_OK, (p) => {
            socket.to(`session:${p.sessionId}`).emit(SocketEvents.SESSION_SCAN_OK, p);
            io.to('proctors').emit(SocketEvents.SESSION_SCAN_OK, p);
            console.log(`[socket] scan:ok session=${p.sessionId}`);
        });
        socket.on(SocketEvents.SESSION_SCAN_ISSUES, (p) => {
            socket.to(`session:${p.sessionId}`).emit(SocketEvents.SESSION_SCAN_ISSUES, p);
            io.to('proctors').emit(SocketEvents.SESSION_SCAN_ISSUES, p);
            console.log(`[socket] scan:issues session=${p.sessionId} count=${p.issues.length}`);
        });
        socket.on(SocketEvents.SESSION_FACE_ALERT, (p) => {
            socket.to(`session:${p.sessionId}`).emit(SocketEvents.SESSION_FACE_ALERT, p);
            io.to('proctors').emit(SocketEvents.SESSION_FACE_ALERT, p);
        });
        // ── Looking-away alert (no counter — relay to session + proctors) ───────
        socket.on(SocketEvents.SESSION_LOOKING_AWAY, (p) => {
            io.to(`session:${p.sessionId}`).emit(SocketEvents.SESSION_LOOKING_AWAY, p);
            io.to('proctors').emit(SocketEvents.SESSION_LOOKING_AWAY, p);
        });
        // ── Room scan blob ──────────────────────────────────────────────────────
        // Secondary sends a single blob after the 10-second scan.
        // Saved as scan.webm — proctor reviews via admin dashboard.
        socket.on(SocketEvents.ROOM_SCAN_DONE, async (payload) => {
            try {
                const dir = path.join(REC_DIR, payload.sessionId);
                await fsPromises.mkdir(dir, { recursive: true });
                await fsPromises.writeFile(path.join(dir, 'scan.webm'), payload.blob);
                console.log(`[rec] scan saved session=${payload.sessionId} size=${payload.blob.byteLength}b`);
                await SessionEvent.create({
                    sessionId: payload.sessionId,
                    eventType: 'room_scan_complete',
                    payload: JSON.stringify({ sizeBytes: payload.blob.byteLength }),
                }).catch(() => { });
                socket.to(`session:${payload.sessionId}`).emit(SocketEvents.ROOM_SCAN_DONE, { sessionId: payload.sessionId });
                io.to('proctors').emit(SocketEvents.ROOM_SCAN_DONE, { sessionId: payload.sessionId });
            }
            catch (err) {
                console.error('[rec] scan save failed:', err);
            }
        });
        // ── Exam flag counting ──────────────────────────────────────────────────
        // Primary emits EXAM_FLAG when a violation is detected after Take Exam.
        // Server increments the per-flag counter in session_flags table.
        // If count reaches threshold → emit SESSION_CLOSED to terminate the session.
        socket.on(SocketEvents.EXAM_FLAG, async (payload) => {
            try {
                const defaultThreshold = payload.threshold ?? 5;
                // Upsert: create row on first flag, increment on subsequent ones
                const [flag, created] = await SessionFlag.findOrCreate({
                    where: { sessionId: payload.sessionId, flagType: payload.flagType },
                    defaults: {
                        sessionId: payload.sessionId,
                        flagType: payload.flagType,
                        count: 0,
                        threshold: defaultThreshold,
                    },
                });
                // increment() runs an atomic SQL UPDATE — safe under concurrent requests
                await flag.increment('count');
                await flag.reload();
                const ack = {
                    sessionId: payload.sessionId,
                    flagType: payload.flagType,
                    count: flag.count,
                    threshold: flag.threshold,
                    remaining: Math.max(0, flag.threshold - flag.count),
                };
                // Send count back to primary so the UI can show "Warning 3/5"
                socket.emit(SocketEvents.EXAM_FLAG_ACK, ack);
                // Forward to proctor dashboard
                io.to('proctors').emit(SocketEvents.EXAM_FLAG_ACK, { ...ack, source: payload.source });
                await SessionEvent.create({
                    sessionId: payload.sessionId,
                    eventType: 'exam_flag',
                    payload: JSON.stringify({ ...payload, count: flag.count }),
                }).catch(() => { });
                console.log(`[exam] flag session=${payload.sessionId} type=${payload.flagType} count=${flag.count}/${flag.threshold}`);
                // ── Threshold reached → terminate session ──────────────────────────
                if (flag.count >= flag.threshold) {
                    const closed = {
                        sessionId: payload.sessionId,
                        reason: 'flag_limit_reached',
                        flagType: payload.flagType,
                        flagCount: flag.count,
                    };
                    // Notify every device in the session + proctors
                    io.to(`session:${payload.sessionId}`).emit(SocketEvents.SESSION_CLOSED, closed);
                    io.to('proctors').emit(SocketEvents.SESSION_CLOSED, closed);
                    await Session.update({ status: 'ended' }, { where: { id: payload.sessionId } }).catch(() => { });
                    await SessionEvent.create({
                        sessionId: payload.sessionId,
                        eventType: 'session_terminated',
                        payload: JSON.stringify(closed),
                    }).catch(() => { });
                    console.log(`[exam] SESSION TERMINATED session=${payload.sessionId} flag=${payload.flagType} count=${flag.count}`);
                }
            }
            catch (err) {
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
        socket.on(SocketEvents.RECORDING_CHUNK, (payload) => {
            try {
                const stream = getOrCreateStream(payload.sessionId, payload.role);
                stream.write(payload.chunk);
                // No console.log — fires too frequently at scale (20+/sec per 100 users)
            }
            catch (err) {
                console.error('[rec] chunk write failed:', err);
            }
        });
        // ── Disconnect ──────────────────────────────────────────────────────────
        socket.on('disconnect', async (reason) => {
            console.log(`[socket] -disconnect id=${socket.id} reason=${reason}`);
            const sessionId = socket.data.sessionId;
            const socketRole = socket.data.role;
            // Close write stream for this role (flush buffer to disk)
            if (sessionId && socketRole)
                closeStream(sessionId, socketRole);
            if (!sessionId || socketRole !== 'secondary')
                return;
            await Device.update({ disconnectedAt: new Date() }, { where: { socketId: socket.id } }).catch(() => { });
            await Pairing.update({ unpairedAt: new Date(), unpairReason: 'disconnect' }, { where: { sessionId, unpairedAt: null } }).catch(() => { });
            await SessionEvent.create({
                sessionId,
                eventType: 'secondary_disconnected',
                payload: JSON.stringify({ socketId: socket.id, reason }),
            }).catch(() => { });
            // Notify primary
            const room = io.sockets.adapter.rooms.get(`session:${sessionId}`);
            if (room) {
                for (const sid of room) {
                    const s = io.sockets.sockets.get(sid);
                    if (s?.data.role === 'primary') {
                        const up = { sessionId, reason: 'disconnect' };
                        s.emit(SocketEvents.SESSION_UNPAIRED, up);
                        io.to('proctors').emit(SocketEvents.SESSION_UNPAIRED, up);
                        break;
                    }
                }
            }
            console.log(`[socket] UNPAIRED session=${sessionId} (secondary disconnected)`);
        });
    });
}
