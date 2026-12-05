import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
export default defineConfig(function (_a) {
    var command = _a.command;
    return ({
        base: command === 'build' ? '/360poc/proctor/' : '/',
        plugins: [react()],
        server: {
            port: 5174,
            host: true,
            strictPort: true,
        },
        resolve: {
            alias: {
                '@360/shared': path.resolve(__dirname, '../../packages/shared/src'),
            },
        },
    });
});
