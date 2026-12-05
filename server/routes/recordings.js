import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const router = Router();
// Always resolve to <project-root>/recordings/ regardless of cwd
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REC_DIR = path.resolve(__dirname, '../../../recordings');
// GET /api/recordings/:sessionId — list files
router.get('/:sessionId', (req, res) => {
    const { sessionId } = req.params;
    if (!/^[0-9a-f-]{36}$/i.test(sessionId))
        return res.status(400).json({ error: 'Bad id' });
    const dir = path.join(REC_DIR, sessionId);
    if (!fs.existsSync(dir))
        return res.json([]);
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
    if (!/^[0-9a-f-]{36}$/i.test(sessionId))
        return res.status(400).end();
    const filename = path.basename(req.params.filename);
    if (!filename.endsWith('.webm'))
        return res.status(400).end();
    const filePath = path.join(REC_DIR, sessionId, filename);
    if (!fs.existsSync(filePath))
        return res.status(404).end();
    const stat = fs.statSync(filePath);
    const total = stat.size;
    const range = req.headers.range;
    res.setHeader('Content-Type', 'video/webm');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (range) {
        // Partial content response (needed for video seeking in browser)
        const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
        const start = parseInt(startStr, 10);
        const end = endStr ? parseInt(endStr, 10) : total - 1;
        const chunkSize = end - start + 1;
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', chunkSize);
        res.status(206); // Partial Content
        const stream = fs.createReadStream(filePath, { start, end });
        stream.pipe(res);
    }
    else {
        // Full file response
        res.setHeader('Content-Length', total);
        res.status(200);
        fs.createReadStream(filePath).pipe(res);
    }
});
export default router;
