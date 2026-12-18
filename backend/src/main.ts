import type { Server } from 'node:http'
import { serve } from '@hono/node-server'
import { createApp } from './app.js'
import { createAuth } from './auth/auth.js'
import { createDb } from './db/index.js'
import { migrate } from './db/migrate.js'
import { loadEnv } from './env.js'
import { allowedOrigins } from './http/origins.js'
import { allJobs } from './jobs/registry.js'
import { createJobRunner } from './jobs/runner.js'
import { photonGeocoder } from './locations/photon.js'
import { consoleMailer, smtpMailer } from './mail/mailer.js'
import { createRealtimeHub } from './realtime/hub.js'
import { s3Storage } from './storage/s3.js'

const env = loadEnv()
await migrate(env.DATABASE_URL, line => console.log(`[migrate] ${line}`))
const { db, pool } = createDb(env.DATABASE_URL)
const mailer = env.SMTP_URL ? smtpMailer(env.SMTP_URL, env.MAIL_FROM) : consoleMailer()
const auth = createAuth({ env, db, mailer })
const realtime = await createRealtimeHub({ db, databaseUrl: env.DATABASE_URL, auth, origins: allowedOrigins(env) })
const storage = s3Storage({
  endpoint: env.S3_ENDPOINT,
  region: env.S3_REGION,
  bucket: env.S3_BUCKET,
  accessKeyId: env.S3_ACCESS_KEY_ID,
  secretAccessKey: env.S3_SECRET_ACCESS_KEY,
})
const jobs = createJobRunner(env.DATABASE_URL)
const geocoder = photonGeocoder({ url: env.PHOTON_URL, userAgent: `Pebble (${env.APP_URL})` })
const deps = { env, db, mailer, realtime, storage, auth, jobs, geocoder }
const app = createApp(deps)
await jobs.start(allJobs(deps))

const server = serve({ fetch: app.fetch, port: env.PORT, hostname: '0.0.0.0' }, info => {
  console.log(`Pebble API listening on http://127.0.0.1:${info.port}`)
}) as Server
realtime.attach(server)

let stopping = false
async function shutdown(signal: string) {
  if (stopping) return
  stopping = true
  console.log(`${signal}: shutting down`)
  server.close()
  await Promise.allSettled([jobs.stop(), realtime.close()])
  await pool.end().catch(() => {})
  process.exit(0)
}
process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
