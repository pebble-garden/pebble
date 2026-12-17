import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

const apiPort = process.env.API_PORT ?? 3001
const proxy = { '/api': `http://127.0.0.1:${apiPort}` }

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
