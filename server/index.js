import express from 'express';
import http from 'node:http';
import cors from 'cors';
import { Server as SocketIOServer } from 'socket.io';
import { env } from './config/env.js';
import { initDb } from './db/sequelize.js';
import { registerSocketHandlers } from './sockets/index.js';
import sessionsRouter, { setIo } from './routes/sessions.js';
import recordingsRouter from './routes/recordings.js';
async function bootstrap() {
    const app = express();
    const allowedOrigins = [env.cors.webOrigin, env.cors.proctorOrigin];
    const corsOrigin = env.nodeEnv === 'development' ? true : allowedOrigins;
    app.use(cors({ origin: corsOrigin, credentials: true }));
    app.use(express.json({ limit: '2mb' }));
    app.use('/api/sessions', sessionsRouter);
    app.use('/api/recordings', recordingsRouter);
    app.get('/health', (_req, res) => {
        res.json({ status: 'ok', uptime: process.uptime(), ts: Date.now(), env: env.nodeEnv });
    });
    const httpServer = http.createServer(app);
    const io = new SocketIOServer(httpServer, {
        cors: { origin: env.nodeEnv === 'development' ? true : allowedOrigins, credentials: true },
        // WebSocket-only — no HTTP long-polling fallback.
        // Benefits for cluster mode:
        //   • Once the WebSocket upgrade completes, the TCP connection is pinned to one
        //     worker process — no sticky-session middleware needed.
        //   • Eliminates the 30–40 % overhead of polling transports at high concurrency.
        transports: ['websocket'],
        // Needed for room-scan blob uploads (~2–10 MB after 10-second scan)
        maxHttpBufferSize: 100 * 1024 * 1024, // 100 MB
    });
    setIo(io);
    registerSocketHandlers(io);
    try {
        await initDb();
        console.log(`[db] connected to ${env.db.name}@${env.db.host}:${env.db.port}`);
    }
    catch (err) {
        console.error('[db] connection failed:', err);
        process.exit(1);
    }
    httpServer.listen(env.port, () => {
        console.log(`[server] listening on http://localhost:${env.port} (worker ${process.env.NODE_APP_INSTANCE ?? '0'})`);
        console.log(`[cors] allowed origins: ${allowedOrigins.join(', ')}`);
    });
    const shutdown = (signal) => {
        console.log(`[server] ${signal} received, shutting down`);
        httpServer.close(() => process.exit(0));
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
}
bootstrap().catch((err) => {
    console.error('[server] fatal:', err);
    process.exit(1);
});
