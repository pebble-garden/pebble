import { describe, expect, it } from 'vitest'
import { testEnv } from './harness.js'

const production = (settings: Record<string, string>) => () => testEnv({ NODE_ENV: 'production', ...settings })

describe('loadEnv', () => {
  it('lets mail and the proxy count stay unset outside production', () => {
    const env = testEnv({ NODE_ENV: 'development' })
    expect(env.SMTP_URL).toBeUndefined()
    expect(env.TRUST_PROXY_HOPS).toBe(0)
  })

  it('starts in production when mail and the proxy count are both set', () => {
    expect(production({ SMTP_URL: 'smtps://mail.test:465', TRUST_PROXY_HOPS: '2' })().TRUST_PROXY_HOPS).toBe(2)
    expect(production({ SMTP_URL: 'smtps://mail.test:465', TRUST_PROXY_HOPS: '0' })().TRUST_PROXY_HOPS).toBe(0)
  })

  it('refuses to start in production without SMTP_URL', () => {
    expect(production({ TRUST_PROXY_HOPS: '2' })).toThrow(/SMTP_URL: Required in production/)
    expect(production({ SMTP_URL: '', TRUST_PROXY_HOPS: '2' })).toThrow(/SMTP_URL: Required in production/)
  })

  it('refuses to start in production without an explicit TRUST_PROXY_HOPS', () => {
    expect(production({ SMTP_URL: 'smtps://mail.test:465' })).toThrow(/TRUST_PROXY_HOPS: Required in production/)
    expect(production({ SMTP_URL: 'smtps://mail.test:465', TRUST_PROXY_HOPS: '' })).toThrow(/TRUST_PROXY_HOPS: Required in production/)
  })
})

it('rejects incomplete Google OAuth configuration', () => {
  expect(() => testEnv({ GOOGLE_CLIENT_ID: 'id' })).toThrow(/both Google/)
  expect(() => testEnv({ GOOGLE_CLIENT_SECRET: 'secret' })).toThrow(/both Google/)
})
