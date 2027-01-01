// @vitest-environment node
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { build } from 'vite'
import { expect, it, vi } from 'vitest'
import { uiAliases } from '../../vite.config'
import { mobileEntry } from '../../vite.mobile.config'

it.each(['web', 'mobile'])('builds the sign-in screens into the app and keeps them out of the public site: %s', async product => {
  vi.stubEnv('NODE_ENV', 'production')
  try {
    const result = await build({
      root: fileURLToPath(new URL('../..', import.meta.url)),
      configFile: false,
      resolve: { alias: uiAliases },
      envDir: false,
      mode: 'production',
      plugins: [react(), ...(product === 'mobile' ? [mobileEntry] : [])],
      logLevel: 'error',
      build: { outDir: 'dist/web', write: false },
    })
    const outputs = Array.isArray(result) ? result : [result]
    const chunks = outputs.flatMap(output => 'output' in output ? output.output : [])
      .filter(output => output.type === 'chunk')
    expect(chunks.length).toBeGreaterThan(0)
    const javascript = chunks.map(chunk => chunk.code).join('\n')
    expect(javascript.includes('auth-password')).toBe(product === 'mobile')
  } finally {
    vi.unstubAllEnvs()
  }
}, 30_000)
