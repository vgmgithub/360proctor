import { Router } from 'express';
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { Session, SessionEvent, Device, Pairing, SessionFlag } from '../db/models/index.js';
import { signToken } from '../lib/token.js';
const router = Router();
// ── Proctor notification (set after io is available) ──────────────────────────
let _io = null;
export function setIo(io) { _io = io; }
// ── POST / — create session ────────────────────────────────────────────────────
router.post('/', async (req, res) => {
    try {
        const webOrigin = req.body?.webOrigin ??
            req.headers.origin ??
            'http://localhost:5173';
        const sessionId = crypto.randomUUID();
        await Session.create({ id: sessionId });
        const primaryToken = signToken({ sessionId, role: 'primary' });
        const secondaryToken = signToken({ sessionId, role: 'secondary' });
        const secondaryUrl = `${webOrigin}/?sid=${sessionId}&tok=${encodeURIComponent(secondaryToken)}`;
        const qrDataUrl = await QRCode.toDataURL(secondaryUrl, {
            width: 256, margin: 2,
            color: { dark: '#000000', light: '#ffffff' },
        });
        await SessionEvent.create({
            sessionId,
            eventType: 'session_created',
            payload: JSON.stringify({ webOrigin }),
        });
        // Notify any connected proctors
        _io?.to('proctors').emit('session:created', { sessionId, createdAt: Date.now() });
        console.log(`[sessions] created ${sessionId}`);
        res.json({ sessionId, primaryToken, secondaryUrl, qrDataUrl });
    }
    catch (err) {
        console.error('[sessions] create failed:', err);
        res.status(500).json({ error: 'Failed to create session' });
    }
});
// ── GET / — list sessions with stats ──────────────────────────────────────────
router.get('/', async (_req, res) => {
    try {
        const sessions = await Session.findAll({
            order: [['createdAt', 'DESC']],
            limit: 100,
        });
        const data = await Promise.all(sessions.map(async (s) => {
            const events = await SessionEvent.findAll({
                where: { sessionId: s.id },
                order: [['createdAt', 'ASC']],
            });
            const flagEvents = events.filter(e => e.eventType === 'ai_flag');
            const hasScan = events.some(e => e.eventType === 'room_scan_complete');
            const isPaired = events.some(e => e.eventType === 'paired');
            const isTerminated = events.some(e => e.eventType === 'session_terminated');
            const lastFlag = flagEvents[flagEvents.length - 1];
            const lastEvent = events[events.length - 1];
            return {
                id: s.id,
                status: s.status,
                createdAt: s.createdAt,
                updatedAt: s.updatedAt,
                terminated: isTerminated,
                paired: isPaired,
                roomScanDone: hasScan,
                aiFlagCount: flagEvents.length,
                lastFlagAt: lastFlag?.createdAt ?? null,
                lastEventAt: lastEvent?.createdAt ?? null,
            };
        }));
        res.json(data);
    }
    catch (err) {
        console.error('[sessions] list failed:', err);
        res.status(500).json({ error: 'Failed to list sessions' });
    }
});
// ── POST /clear-all — truncate all 4 tables ────────────────────────────────────
router.post('/clear-all', async (_req, res) => {
    try {
        // Delete child rows first (FK order), then parent
        await SessionEvent.destroy({ where: {} });
        await SessionFlag.destroy({ where: {} });
        await Device.destroy({ where: {} });
        await Pairing.destroy({ where: {} });
        await Session.destroy({ where: {} });
        console.log('[sessions] clear-all: all tables wiped');
        res.json({ ok: true });
    }
    catch (err) {
        console.error('[sessions] clear-all failed:', err);
        res.status(500).json({ error: 'Failed to clear sessions' });
    }
});
// ── GET /:id/events — event log ────────────────────────────────────────────────
router.get('/:id/events', async (req, res) => {
    try {
        const events = await SessionEvent.findAll({
            where: { sessionId: req.params.id },
            order: [['createdAt', 'ASC']],
            limit: 500,
        });
        res.json(events.map(e => ({
            id: e.id,
            eventType: e.eventType,
            payload: e.getPayload(),
            createdAt: e.createdAt,
        })));
    }
    catch (err) {
        console.error('[sessions] events failed:', err);
        res.status(500).json({ error: 'Failed to load events' });
    }
});
export default router;
