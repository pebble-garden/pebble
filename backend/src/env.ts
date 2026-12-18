import { z } from 'zod'

const list = z.string().optional().transform(value => (value ?? '').split(',').map(item => item.trim()).filter(Boolean))

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  DATABASE_URL: z.string().min(1),
  APP_URL: z.url(),
  CORS_ORIGINS: list,
  // Signs session cookies, bearer tokens and the tokens in emailed links.
  AUTH_SECRET: z.string().min(32),
  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().default('Pebble <no-reply@pebble.garden>'),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  // Number of reverse proxies in front of the API whose X-Forwarded-For entries are trusted.
  // An empty value counts as unset.
  TRUST_PROXY_HOPS: z.preprocess(value => (value === '' ? undefined : value), z.coerce.number().int().min(0).max(5).optional()),
  // Photo storage: any S3-compatible store (Garage), addressed path-style.
  S3_ENDPOINT: z.url(),
  S3_REGION: z.string().min(1).default('garage'),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
})
  // Without SMTP the API prints mail, sign-in links included, to its log instead of sending it.
  .refine(env => env.NODE_ENV !== 'production' || Boolean(env.SMTP_URL), { path: ['SMTP_URL'], message: 'Required in production' })
  // The count decides whose address the rate limits see, so production states it, 0 included.
  .refine(env => env.NODE_ENV !== 'production' || env.TRUST_PROXY_HOPS !== undefined, { path: ['TRUST_PROXY_HOPS'], message: 'Required in production' })
  .transform(env => ({ ...env, TRUST_PROXY_HOPS: env.TRUST_PROXY_HOPS ?? 0 }))

export type Env = z.infer<typeof schema>

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = schema.safeParse(source)
  if (!parsed.success) {
    const problems = parsed.error.issues.map(issue => `  ${issue.path.join('.')}: ${issue.message}`).join('\n')
    throw new Error(`Invalid server configuration:\n${problems}`)
  }
  return parsed.data
}
