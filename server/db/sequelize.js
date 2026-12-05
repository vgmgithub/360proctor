import { Sequelize } from 'sequelize';
import { env } from '../config/env.js';
export const sequelize = new Sequelize(env.db.name, env.db.user, env.db.password, {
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
        charset: 'utf8',
        collate: 'utf8_unicode_ci',
    },
});
export async function initDb() {
    await sequelize.authenticate();
    // Importing models registers them with the sequelize instance
    await import('./models/index.js');
    await sequelize.sync({ alter: true });
    console.log('[db] models synced');
}
