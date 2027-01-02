import { defineConfig } from '@playwright/test'
import { arch } from '../snapshot-platform'

export default defineConfig({
  testDir: '.',
  updateSnapshots: 'none',
  testMatch: 'components.spec.ts',
  snapshotPathTemplate: '{testDir}/snapshots/' + (arch ? 'arch' : 'ubuntu') + '/{arg}{ext}',
  use: {
    baseURL: 'http://127.0.0.1:6016',
    reducedMotion: 'reduce',
    viewport: { width: 320, height: 760 },
  },
  webServer: {
    command: 'pnpm exec vite --config tests/design/vite.config.ts --host 127.0.0.1 --port 6016 --strictPort',
    cwd: new URL('../../', import.meta.url).pathname,
    url: 'http://127.0.0.1:6016/tests/design/fixtures/',
  },
})
