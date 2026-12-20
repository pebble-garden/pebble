import { z } from 'zod'

/**
 * Text the database holds and gives back unchanged, of at most `max` characters: no NUL and no
 * half of a surrogate pair, with its length counted in code points as Postgres counts it, so an
 * emoji counts once. (`/u` reads a whole pair as one character, so only a stray half matches.)
 */
export const storedText = (max: number) => z.string()
  .refine(value => !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value), 'Use valid text.')
  .refine(value => Array.from(value).length <= max, `Use at most ${max} characters.`)
