import type { Context } from 'hono'
import type { z } from 'zod'
import { badRequest } from './errors.js'

function issues(error: z.ZodError) {
  return error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message }))
}

/** Parses the JSON body with `schema`; malformed JSON and schema failures are 400 `invalid_request`. */
export async function body<S extends z.ZodType>(c: Context, schema: S): Promise<z.infer<S>> {
  let raw: unknown
  try {
    raw = await c.req.json()
  } catch {
    throw badRequest('invalid_json', 'The request body must be valid JSON.')
  }
  const parsed = schema.safeParse(raw)
  if (!parsed.success) throw badRequest('invalid_request', 'Some fields are missing or invalid.', issues(parsed.error))
  return parsed.data
}

export function query<S extends z.ZodType>(c: Context, schema: S, repeated: string[] = []): z.infer<S> {
  const fields: Record<string, string | string[] | undefined> = c.req.query()
  for (const key of repeated) {
    const values = c.req.queries(key)
    if (values && values.length > 1) fields[key] = values
  }
  const parsed = schema.safeParse(fields)
  if (!parsed.success) throw badRequest('invalid_request', 'Some query parameters are invalid.', issues(parsed.error))
  return parsed.data
}

export function param<S extends z.ZodType>(c: Context, name: string, schema: S): z.infer<S> {
  const parsed = schema.safeParse(c.req.param(name))
  if (!parsed.success) throw badRequest('invalid_request', `Invalid ${name}.`)
  return parsed.data
}
