import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { uiAliases } from '../../vite.config'

// Local browser fixtures only. Do not inherit the application API proxy or .env.
export default defineConfig({
  envDir: false,
  cacheDir: 'node_modules/.vite-design',
  plugins: [react()],
  resolve: { alias: uiAliases },
})
