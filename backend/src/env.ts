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
  // The Photon server that finds places by name and names the area at a position. Unset or
  // empty: the public one.
  PHOTON_URL: z.string().optional().transform(value => value || 'https://photon.komoot.io').pipe(z.url()),
  // The key file of a Firebase service account, as JSON. Without it no push notification is sent.
  FCM_SERVICE_ACCOUNT_JSON: z.string().optional(),
  // The users who may see everyone's activity on the usage dashboard. Unset: nobody.
  DASHBOARD_ADMIN_USER_IDS: list.pipe(z.array(z.uuid().toLowerCase())),
})
  .refine(env => Boolean(env.GOOGLE_CLIENT_ID) === Boolean(env.GOOGLE_CLIENT_SECRET),
    { path: ['GOOGLE_CLIENT_ID'], message: 'Provide both Google OAuth credentials or neither' })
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
