import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'node:path';
export default defineConfig(function (_a) {
    var command = _a.command;
    return ({
        base: command === 'build' ? '/360poc/' : '/',
        plugins: [
            react(),
            VitePWA({
                // 'prompt' (not 'autoUpdate'): autoUpdate bakes self.skipWaiting() +
                // clientsClaim() into the generated SW, so a new deploy silently claims
                // and reloads every open tab — including a candidate mid-exam — the
                // instant it installs. 'prompt' leaves the new SW waiting until the
                // page explicitly asks for it, which is exactly what UpdateButton
                // (App.tsx) already does on click — this was built but defeated by the
                // autoUpdate setting. (v3.5.29)
                registerType: 'prompt',
                includeAssets: ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png'],
                manifest: {
                    name: '360 Proctor',
                    short_name: '360 Proctor',
                    description: 'Dual-device exam proctoring — secondary camera',
                    theme_color: '#0b0d10',
                    background_color: '#0b0d10',
                    display: 'standalone',
                    orientation: 'portrait',
                    start_url: '/360poc/',
                    scope: '/360poc/',
                    icons: [
                        {
                            src: '/360poc/icon-192.png',
                            sizes: '192x192',
                            type: 'image/png',
                            purpose: 'any',
                        },
                        {
                            src: '/360poc/icon-512.png',
                            sizes: '512x512',
                            type: 'image/png',
                            purpose: 'maskable',
                        },
                    ],
                },
                workbox: {
                    // Only precache the app shell; don't cache API/socket traffic
                    globPatterns: ['**/*.{js,css,html}'],
                    navigateFallback: '/360poc/index.html',
                    // Only handle the candidate app — never intercept the proctor sub-path
                    navigateFallbackAllowlist: [/^\/360poc\/(?!proctor)/],
                    navigateFallbackDenylist: [/^\/360poc\/proctor/],
                    runtimeCaching: [],
                },
            }),
        ],
        server: {
            port: 5173,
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
