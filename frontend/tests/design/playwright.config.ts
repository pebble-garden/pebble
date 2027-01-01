import { defineConfig } from '@playwright/test'

export default defineConfig({
  updateSnapshots: 'none',
  testDir: '.',
  testMatch: 'catalog.spec.ts',
  snapshotPathTemplate: '{testDir}/snapshots/{arg}{ext}',
  use: {
    baseURL: 'http://127.0.0.1:6016',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'en-US',
    timezoneId: 'America/New_York',
    reducedMotion: 'reduce',
    viewport: { width: 320, height: 760 },
  },
  webServer: {
    command: 'pnpm exec vite preview --outDir dist/storybook --host 127.0.0.1 --port 6016 --strictPort',
    cwd: new URL('../../', import.meta.url).pathname,
    url: 'http://127.0.0.1:6016/index.json',
  },
})
