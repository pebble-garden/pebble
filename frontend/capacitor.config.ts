import type { CapacitorConfig } from '@capacitor/cli'

// Cleartext HTTP (and mixed content) is only for the dev APK, whose backend is the emulator's plain-http
// 10.0.2.2 host; set CAP_CLEARTEXT=1 for its `cap sync`. Hosted builds get a locked-down WebView.
const cleartext = process.env.CAP_CLEARTEXT === '1'

const config: CapacitorConfig = {
  // Must be globally unique on Google Play and can never change after publishing.
  appId: 'garden.pebble.android',
  appName: 'Pebble',
  // Matches build.outDir in vite.mobile.config.ts (Android and future iOS).
  webDir: 'dist/mobile',
  server: {
    // WebView origin becomes https://localhost (this is what the API's CORS allow-list expects).
    androidScheme: 'https',
    cleartext,
  },
  android: {
    allowMixedContent: cleartext,
  },
  plugins: {
    // Show Android alerts while the app is open as well as in the background.
    PushNotifications: { presentationOptions: ["alert"] },
    // Capacitor 8 injects --safe-area-inset-* variables; the stylesheets pad with env(safe-area-inset-*).
    SystemBars: { insetsHandling: 'css' },
    // Requests are the WebView's own fetch, never CapacitorHttp. Its native client sends no Origin
    // header and keeps the API's session cookie in a jar the page cannot clear: the API refuses a
    // cookie-carrying write without an Origin, and a signed-out app would stay authenticated.
    CapacitorHttp: { enabled: false },
  },
}

export default config