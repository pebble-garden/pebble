import { hash, verify } from '@node-rs/argon2'
import bcrypt from 'bcryptjs'

// OWASP-recommended argon2id parameters (19 MiB, 2 iterations).
const options = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const

export const hashPassword = (password: string) => hash(password, options)

/** Verifies argon2id hashes and the bcrypt hashes carried over from Supabase Auth. */
export async function verifyPassword({ hash: stored, password }: { hash: string, password: string }): Promise<boolean> {
  if (stored.startsWith('$argon2')) return verify(stored, password).catch(() => false)
  if (/^\$2[aby]\$/.test(stored)) return bcrypt.compare(password, stored)
  return false
}
