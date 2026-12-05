import { io, type Socket } from 'socket.io-client';
import type { DeviceRole } from '@360/shared';

// Dev: localhost:4000 with default /socket.io/ path
// Prod: full domain with /360poc/socket.io/ (Nginx rewrites prefix before proxy)
const SERVER_URL = import.meta.env.VITE_SERVER_URL ?? (import.meta.env.DEV ? window.location.origin : 'http://localhost:4000');
const SOCKET_PATH = import.meta.env.VITE_SOCKET_PATH ?? '/socket.io/';

export function createSocket(role: DeviceRole): Socket {
  return io(SERVER_URL, {
    path: SOCKET_PATH,
    auth: { role },
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
  });
}
