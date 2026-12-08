import { Sequelize } from 'sequelize';
import { EXAM_FLAG_TYPES } from '@360/shared';
import { env } from '../config/env.js';

export const sequelize = new Sequelize(
  env.db.name,
  env.db.user,
  env.db.password,
  {
    host: env.db.host,
    port: env.db.port,
    dialect: 'mysql',
    logging: env.nodeEnv === 'development' ? (msg) => console.log(`[sql] ${msg}`) : false,
    // max: 50 — supports 6,000+ concurrent sessions across all cluster workers.
    // Each worker gets a proportional share of the pool (Sequelize manages per-process).
    pool: { max: 50, min: 2, acquire: 30000, idle: 10000 },
    define: {
      timestamps: true,
      underscored: true,
      // utf8mb4 (MySQL 8 default) instead of the legacy 3-byte 'utf8' alias —
      // full Unicode support (emoji, etc.). Was 'utf8'/'utf8_unicode_ci' for
      // MySQL 5.1 compatibility.
      charset: 'utf8mb4',
      collate: 'utf8mb4_unicode_ci',
    },
  }
);

export async function initDb(): Promise<void> {
  await sequelize.authenticate();
  // Importing models registers them with the sequelize instance
  await import('./models/index.js');

  // Create any MISSING tables only. We deliberately do NOT use { alter: true } on
  // every boot: Sequelize's alter re-adds indexes each time without reliably
  // detecting the existing ones, so repeated restarts accumulate duplicate indexes
  // until MySQL trips its 64-keys-per-table limit ("ER_TOO_MANY_KEYS") and the
  // sync throws — which used to crash-loop the whole server. A failure here must
  // never stop the server from listening, so it's caught, not fatal. (v3.5.24)
  try {
    await sequelize.sync();
  } catch (err) {
    console.error('[db] sync warning (continuing without it):', err);
  }

  // Targeted, idempotent schema top-ups that plain sync() won't apply to tables
  // that already exist (e.g. adding a value to an ENUM). Safe to run every boot.
  await ensureSchemaPatches();
  console.log('[db] models synced');
}

// Apply small, idempotent column patches for schema changes that don't warrant a
// full migration tool. Each is wrapped so one failing patch can't abort startup.
async function ensureSchemaPatches(): Promise<void> {
  // Keep session_flags.flag_type in step with packages/shared/flags.json. Values
  // are only ever appended there, so this MODIFY never drops an in-use value, and
  // re-running it on an up-to-date table is a harmless no-op.
  try {
    const values = EXAM_FLAG_TYPES.map(t => `'${t}'`).join(',');
    await sequelize.query(
      `ALTER TABLE session_flags MODIFY COLUMN flag_type ENUM(${values}) NOT NULL`,
    );
  } catch (err) {
    console.error('[db] flag_type ENUM patch skipped:', err);
  }
}
