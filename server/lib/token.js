import crypto from 'node:crypto';
import { env } from '../config/env.js';
export function signToken(payload) {
    const full = { ...payload, exp: Date.now() + 24 * 60 * 60 * 1000 };
    const encoded = Buffer.from(JSON.stringify(full)).toString('base64url');
    const sig = crypto.createHmac('sha256', env.sessionSecret).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
}
export function verifyToken(token) {
    const lastDot = token.lastIndexOf('.');
    if (lastDot === -1)
        throw new Error('Malformed token');
    const encoded = token.slice(0, lastDot);
    const sig = token.slice(lastDot + 1);
    const expected = crypto
        .createHmac('sha256', env.sessionSecret)
        .update(encoded)
        .digest('base64url');
    if (sig !== expected)
        throw new Error('Invalid token signature');
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (payload.exp < Date.now())
        throw new Error('Token expired');
    return payload;
}
