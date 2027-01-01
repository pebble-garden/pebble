import { defineConfig } from '@playwright/test'
import { readFileSync } from 'node:fs'

const arch = process.platform === 'linux' && /^ID=arch$/m.test(readFileSync('/etc/os-release', 'utf8'))

export default defineConfig({
  testDir: '.',
  updateSnapshots: 'none',
  snapshotPathTemplate: '{testDir}/snapshots/' + (arch ? 'arch' : 'ubuntu') + '/{arg}{ext}',
  use: {
    reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'America/New_York',
    trace: 'retain-on-failure', screenshot: 'only-on-failure',
  },
  webServer: [6320, 6322].map(port => ({
    command: 'pnpm exec vite preview --strictPort' + (port === 6322 ? ' --config vite.mobile.config.ts' : ''),
    cwd: new URL('../../', import.meta.url).pathname,
    env: { VITE_PREVIEW_PORT: String(port) },
    url: 'http://127.0.0.1:' + port,
  })),
})
