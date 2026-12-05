import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Capacitor config for the 360 Proctor secondary-device APK.
 *
 * We use live-server mode: the WebView loads the production URL directly.
 * This means no re-build is needed when the web app is updated — just
 * redeploy the web dist to saasdemo.sifyitest.com.
 *
 * To build the APK:
 *   1. npm install @capacitor/android -w @360/web
 *   2. cd apps/web && npx cap add android
 *   3. npx cap sync
 *   4. npx cap open android   (opens Android Studio)
 *      — or —
 *   5. npx cap build android  (headless, requires ANDROID_HOME set)
 */
const config: CapacitorConfig = {
  appId:   'com.sifyitest.proctor360',
  appName: '360 Proctor',
  webDir:  'dist',          // used for `cap copy`; ignored in server.url mode

  server: {
    // Live server — APK loads the production web app directly.
    // The user scans the QR → opens the secondary URL inside the WebView.
    url: 'https://saasdemo.sifyitest.com/360poc/',
    cleartext: false,
    androidScheme: 'https',
  },

  android: {
    // Allow camera access in WebView (required for getUserMedia / WebRTC)
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,   // set true while debugging
  },

  plugins: {
    // No extra plugins needed — camera is accessed via browser getUserMedia API
  },
};

export default config;
