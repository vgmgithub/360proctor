import { io, type Socket } from 'socket.io-client';

const SERVER_URL = import.meta.env.VITE_SERVER_URL ?? (import.meta.env.DEV ? window.location.origin : 'http://localhost:4000');
const SOCKET_PATH = import.meta.env.VITE_SOCKET_PATH ?? '/socket.io/';

export function createProctorSocket(): Socket {
  return io(SERVER_URL, {
    path: SOCKET_PATH,
    auth: { role: 'proctor' },
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
  });
}
