import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// The API's PORT, from the same root .env the API reads (or the shell).
const apiPort = loadEnv('development', '..', 'PORT').PORT ?? 3001
// ws: the realtime socket at /api/realtime goes through the proxy too.
const proxy = { '/api': { target: `http://127.0.0.1:${apiPort}`, ws: true } }

// Resolve the same public entry from source, Storybook and tests outside tsconfig's include.
const design = join(dirname(fileURLToPath(import.meta.url)), 'src/design')
export const uiAliases = {
  '@pebble/ui/launch.css': join(design, 'styles/launch.css'),
  '@pebble/ui': join(design, 'index.ts'),
}

export default defineConfig({
  // Mocked unit tests must not inherit a developer's hosted API or credentials.
  // One .env at the repo root serves frontend and backend.
  envDir: process.env.VITEST ? false : '..',
  resolve: { alias: uiAliases },
  plugins: [react()],
  build: {
    outDir: 'dist/web',
  },
  server: { watch: { ignored: ['**/tmp/**', '**/Pebble-Garden-Asset-Work/**', '**/Pebble-Starter/**'] },
    host: '127.0.0.1',
    port: Number(process.env.VITE_PORT ?? 3000),
    strictPort: true,
    proxy,
  },
  preview: {
    host: '127.0.0.1',
    port: Number(process.env.VITE_PREVIEW_PORT ?? 4173),
    strictPort: true,
    proxy,
  },
  test: {
    environment: 'jsdom',
    include: ['tests/unit/**/*.test.{ts,tsx}'],
  },
})
