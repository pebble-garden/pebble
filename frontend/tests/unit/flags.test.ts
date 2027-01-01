import { expect, it } from 'vitest'
import { readFlags } from '../../src/flags'

it('only enables compact login for explicit opt-in', () => {
  expect(readFlags({}).compactLogin).toBe(false)
  for (const value of ['false', '1', 'TRUE', '']) {
    expect(readFlags({ VITE_COMPACT_LOGIN: value }).compactLogin).toBe(false)
  }
  expect(readFlags({ VITE_COMPACT_LOGIN: 'true' }).compactLogin).toBe(true)
})
