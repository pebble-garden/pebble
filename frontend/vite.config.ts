import { loadEnv } from 'vite'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// The API's PORT, from the same root .env the API reads (or the shell).
const apiPort = loadEnv('development', '..', 'PORT').PORT ?? 3001
// ws: the realtime socket at /api/realtime goes through the proxy too.
const proxy = { '/api': { target: `http://127.0.0.1:${apiPort}`, ws: true } }

export default defineConfig({
  // Mocked unit tests must not inherit a developer's hosted API or credentials.
  // One .env at the repo root serves frontend and backend.
  envDir: process.env.VITEST ? false : '..',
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
