import { hash, verify } from '@node-rs/argon2'
import bcrypt from 'bcryptjs'

// OWASP-recommended argon2id parameters (19 MiB, 2 iterations).
const options = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const

export const PASSWORD_MIN = 8
export const PASSWORD_MAX = 128

export const hashPassword = (password: string) => hash(password, options)

/** Verifies argon2id hashes and bcrypt hashes carried over from Supabase Auth. */
export async function verifyPassword(stored: string, password: string): Promise<boolean> {
  if (stored.startsWith('$argon2')) return verify(stored, password).catch(() => false)
  if (/^\$2[aby]\$/.test(stored)) return bcrypt.compare(password, stored)
  return false
}

/** True when the stored hash should be replaced by an argon2id hash after a successful sign-in. */
export const needsRehash = (stored: string) => !stored.startsWith('$argon2id$')

// A fixed hash used to spend comparable time when the account does not exist.
let dummy: Promise<string> | undefined
export async function burnPasswordCheck(password: string) {
  dummy ??= hashPassword('pebble-timing-equalizer')
  await verify(await dummy, password).catch(() => false)
}
