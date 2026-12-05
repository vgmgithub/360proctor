import dotenv from 'dotenv';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// Resolve .env relative to *this source file* so it works regardless of cwd
// (concurrently, npm workspaces, and tsx all spawn with different cwd's).
// Layering: .env is the shared default; .env.local overrides per-machine
// (e.g. when this laptop's MySQL password differs from the team default).
function loadEnv(): void {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const roots = [
    path.resolve(here, '../../..'),    // repo root from server/src/config
    path.resolve(here, '../..'),       // server/ (fallback)
    process.cwd(),                     // cwd (last resort)
  ];
  let baseLoaded = false;
  for (const root of roots) {
    const base = path.join(root, '.env');
    if (!baseLoaded && fs.existsSync(base)) {
      dotenv.config({ path: base });
      baseLoaded = true;
    }
    const local = path.join(root, '.env.local');
    if (fs.existsSync(local)) {
      dotenv.config({ path: local, override: true });
      // Local override wins; keep walking so a root-level .env.local still
      // applies even if cwd happens to be one level down.
    }
    if (baseLoaded) break;
  }
  if (!baseLoaded) {
    // Fall back to process env only (e.g. when running in CI/containers).
    dotenv.config();
  }
}
loadEnv();

function read(key: string, fallback?: string): string {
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
} as const;
