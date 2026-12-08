import { Router, raw } from 'express';
import fsPromises from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Server as SocketIOServer } from 'socket.io';
import { SocketEvents } from '@360/shared';
import { SessionEvent } from '../db/models/index.js';

const router = Router();
// Always resolve to <project-root>/recordings/ regardless of cwd
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REC_DIR = path.resolve(__dirname, '../../../recordings');

// Set after Socket.IO server boots — used to broadcast scan-complete to room + proctors.
let _io: SocketIOServer | null = null;
export function setIo(io: SocketIOServer) { _io = io; }

// Delete every recording on disk — all session sub-folders (and any stray files)
// under REC_DIR — leaving REC_DIR itself in place. Called by the proctor's
// "Clear All" so wiping the database also reclaims the disk the recordings used.
// Without this, recordings accumulated indefinitely until the disk filled and the
// server fell over (errno 28). Returns how many entries were removed. (v3.5.26)
export async function purgeAllRecordings(): Promise<number> {
  let removed = 0;
  try {
    const entries = await fsPromises.readdir(REC_DIR, { withFileTypes: true });
    for (const entry of entries) {
      await fsPromises.rm(path.join(REC_DIR, entry.name), { recursive: true, force: true });
      removed++;
    }
  } catch (err) {
    // A missing recordings dir is fine (nothing to purge); anything else bubbles up.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.error('[rec] purge-all failed:', err);
      throw err;
    }
  }
  return removed;
}

// POST /api/recordings/:sessionId/scan — receive the 360° scan blob over HTTP.
// Replaces the previous socket.emit(ROOM_SCAN_DONE, { blob }) path (v3.5.4):
// socket.io single-emit of multi-MB binary was silently dropping on weak mobile
// networks. HTTP gives us status codes, retry-on-status, and clean server-side
// error handling. After saving, we still emit ROOM_SCAN_DONE over the room +
// proctors room so the primary's existing scan→processing state machine works
// unchanged.
//
// Body is the raw WebM bytes (no multipart wrapper — keeps the client simple
// and avoids the overhead of a multipart parser for a single-file upload).
// Limit is 100 MB to match the previous socket buffer ceiling.
router.post(
  '/:sessionId/scan',
  raw({ type: '*/*', limit: '100mb' }),
  async (req, res) => {
    const { sessionId } = req.params;
    if (!/^[0-9a-f-]{36}$/i.test(sessionId)) {
      return res.status(400).json({ error: 'bad sessionId' });
    }
    const blob = req.body as Buffer | undefined;
    if (!Buffer.isBuffer(blob) || blob.length === 0) {
      return res.status(400).json({ error: 'empty body' });
    }
    try {
      const dir = path.join(REC_DIR, sessionId);
      await fsPromises.mkdir(dir, { recursive: true });
      await fsPromises.writeFile(path.join(dir, 'scan.webm'), blob);
      console.log(`[rec] scan saved (http) session=${sessionId} size=${blob.length}b`);

      await SessionEvent.create({
        sessionId,
        eventType: 'room_scan_complete',
        payload: { sizeBytes: blob.length, via: 'http' },
      }).catch((e) => console.error('[rec] event persist failed:', e));

      // Notify the room + proctors so the primary's state machine can advance.
      // This matches the socket-based ROOM_SCAN_DONE handler's behaviour exactly.
      if (_io) {
        _io.to(`session:${sessionId}`).emit(SocketEvents.ROOM_SCAN_DONE, { sessionId });
        _io.to('proctors').emit(SocketEvents.ROOM_SCAN_DONE, { sessionId });
      }

      return res.json({ ok: true, sizeBytes: blob.length });
    } catch (err) {
      console.error('[rec] scan save failed:', err);
      return res.status(500).json({ error: 'save failed' });
    }
  }
);

// POST /api/recordings/:sessionId/scan-android — receive structured scan JSON from the native Android app.
// The Android secondary runs ML Kit on-device (not WebRTC → primary), so it sends a JSON evidence
// object instead of a video blob. The server emits the same ROOM_SCAN_DONE event as the WebM path
// so the primary's existing state machine is unchanged.
router.post(
  '/:sessionId/scan-android',
  async (req, res) => {
    const { sessionId } = req.params;
    if (!/^[0-9a-f-]{36}$/i.test(sessionId)) {
      return res.status(400).json({ error: 'bad sessionId' });
    }
    const body = req.body as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object') {
      return res.status(400).json({ error: 'empty body' });
    }
    try {
      const dir = path.join(REC_DIR, sessionId);
      await fsPromises.mkdir(dir, { recursive: true });
      await fsPromises.writeFile(
        path.join(dir, 'scan-android.json'),
        JSON.stringify(body, null, 2),
      );
      console.log(`[rec] android scan saved session=${sessionId}`);

      await SessionEvent.create({
        sessionId,
        eventType: 'room_scan_complete',
        payload: { via: 'android', rotation_coverage_deg: body['rotation_coverage_deg'], distinct_scenes: body['distinct_scenes'] },
      }).catch((e) => console.error('[rec] event persist failed:', e));

      if (_io) {
        _io.to(`session:${sessionId}`).emit(SocketEvents.ROOM_SCAN_DONE, { sessionId });
        _io.to('proctors').emit(SocketEvents.ROOM_SCAN_DONE, { sessionId });
      }

      return res.json({ ok: true });
    } catch (err) {
      console.error('[rec] android scan save failed:', err);
      return res.status(500).json({ error: 'save failed' });
    }
  }
);

// GET /api/recordings/:sessionId — list files
router.get('/:sessionId', (req, res) => {
  const { sessionId } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return res.status(400).json({ error: 'Bad id' });

  const dir = path.join(REC_DIR, sessionId);
  if (!fs.existsSync(dir)) return res.json([]);

  const files = fs.readdirSync(dir)
    .filter(f => f.endsWith('.webm'))
    .sort()
    .map(f => {
      const stat = fs.statSync(path.join(dir, f));
      return { name: f, size: stat.size };
    });

  res.json(files);
});

// GET /api/recordings/:sessionId/:filename — stream with range support
// Browsers need Accept-Ranges + proper range responses to seek inside <video>
router.get('/:sessionId/:filename', (req, res) => {
  const { sessionId } = req.params;
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return res.status(400).end();

  const filename = path.basename(req.params.filename);
  if (!filename.endsWith('.webm')) return res.status(400).end();

  const filePath = path.join(REC_DIR, sessionId, filename);
  if (!fs.existsSync(filePath)) return res.status(404).end();

  const stat   = fs.statSync(filePath);
  const total  = stat.size;
  const range  = req.headers.range;

  res.setHeader('Content-Type',        'video/webm');
  res.setHeader('Accept-Ranges',       'bytes');
  res.setHeader('Cache-Control',       'no-cache');
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (range) {
    // Partial content response (needed for video seeking in browser)
    const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
    const start = parseInt(startStr, 10);
    const end   = endStr ? parseInt(endStr, 10) : total - 1;
    const chunkSize = end - start + 1;

    res.setHeader('Content-Range',  `bytes ${start}-${end}/${total}`);
    res.setHeader('Content-Length', chunkSize);
    res.status(206); // Partial Content

    const stream = fs.createReadStream(filePath, { start, end });
    stream.pipe(res);
  } else {
    // Full file response
    res.setHeader('Content-Length', total);
    res.status(200);
    fs.createReadStream(filePath).pipe(res);
  }
});

export default router;
