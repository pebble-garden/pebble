import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  outputDir: '../../test-results/app',
  workers: 1,
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure', reducedMotion: 'reduce' },
  webServer: [
    {
      command: 'pnpm --filter @pebble/backend exec tsx tools/e2e.ts',
      cwd: new URL('../../../', import.meta.url).pathname,
      url: 'http://127.0.0.1:6311/api/ready',
    },
    ...[6310, 6312].map(port => ({
      command: 'pnpm exec vite preview --strictPort' + (port === 6312 ? ' --config vite.mobile.config.ts' : ''),
      cwd: new URL('../../', import.meta.url).pathname,
      env: { PORT: '6311', VITE_PREVIEW_PORT: String(port) },
      url: 'http://127.0.0.1:' + port,
    })),
  ],
})
