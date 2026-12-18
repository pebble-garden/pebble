import type { Env } from '../env.js'

/** Origins whose pages may call the API: the web app, plus those configured for the native shells. */
export const allowedOrigins = (env: Env) => new Set([new URL(env.APP_URL).origin, ...env.CORS_ORIGINS])
