import dotenv from 'dotenv';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
// Resolve .env relative to *this source file* so it works regardless of cwd
// (concurrently, npm workspaces, and tsx all spawn with different cwd's).
function loadEnv() {
    const here = path.dirname(fileURLToPath(import.meta.url));
    // server/src/config/env.ts -> walk up to repo root
    const candidates = [
        path.resolve(here, '../../../.env'), // repo root
        path.resolve(here, '../../.env'), // server/.env (fallback)
        path.resolve(process.cwd(), '.env'), // cwd .env
    ];
    for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
            dotenv.config({ path: candidate });
            return;
        }
    }
    // Fall back to process env only (e.g. when running in CI/containers).
    dotenv.config();
}
loadEnv();
function read(key, fallback) {
    const value = process.env[key] ?? fallback;
    if (value === undefined) {
        throw new Error(`Missing required env var: ${key}`);
    }
    return value;
}
export const env = {
    port: Number(read('PORT', '4000')),
    nodeEnv: read('NODE_ENV', 'development'),
    db: {
        host: read('DB_HOST', '127.0.0.1'),
        port: Number(read('DB_PORT', '3306')),
        user: read('DB_USER', 'root'),
        password: read('DB_PASSWORD', ''),
        name: read('DB_NAME', '360poc'),
    },
    sessionSecret: read('SESSION_SECRET'),
    cors: {
        webOrigin: read('WEB_ORIGIN', 'http://localhost:5173'),
        proctorOrigin: read('PROCTOR_ORIGIN', 'http://localhost:5174'),
    },
};
