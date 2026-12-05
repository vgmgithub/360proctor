// One-shot bootstrap: create the database if it does not already exist.
// Run via `npm run db:create` from the repo root.
import mysql from 'mysql2/promise';
import { env } from '../config/env.js';
async function main() {
    const conn = await mysql.createConnection({
        host: env.db.host,
        port: env.db.port,
        user: env.db.user,
        password: env.db.password,
        multipleStatements: false,
    });
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${env.db.name}\` CHARACTER SET utf8 COLLATE utf8_unicode_ci`);
    console.log(`[db] ensured database \`${env.db.name}\` exists on ${env.db.host}:${env.db.port}`);
    await conn.end();
}
main().catch((err) => {
    console.error('[db] create-db failed:', err);
    process.exit(1);
});
