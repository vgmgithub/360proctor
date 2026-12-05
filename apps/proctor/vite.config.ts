import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';
import path from 'node:path';

// Dev only: API + Socket.IO proxied through this HTTPS origin so the dashboard
// works from other PCs at https://<this-pc>:5174 (see apps/web/vite.config.ts).
const DEV_PROXY = {
  '/api':       { target: 'http://localhost:4000', changeOrigin: true },
  '/socket.io': { target: 'http://localhost:4000', changeOrigin: true, ws: true },
};

export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/360poc/proctor/' : '/',
  plugins: [...(command === 'serve' ? [basicSsl()] : []), react()],
  server: {
    port: 5174,
    host: true,
    strictPort: true,
    proxy: DEV_PROXY,
  },
  resolve: {
    alias: {
      '@360/shared': path.resolve(__dirname, '../../packages/shared/src'),
    },
  },
}));
