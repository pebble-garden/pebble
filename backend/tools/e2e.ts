import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { serve } from '@hono/node-server'
import { createApp } from '../src/app.js'
import { createAuth } from '../src/auth/auth.js'
import { createDb } from '../src/db/index.js'
import { migrate } from '../src/db/migrate.js'
import { loadEnv } from '../src/env.js'
import { events } from '../src/events/schema.js'
import { allowedOrigins } from '../src/http/origins.js'
import { allJobs } from '../src/jobs/registry.js'
import { createJobRunner } from '../src/jobs/runner.js'
import { cannedGeocoder } from '../src/locations/canned.js'
import { captureMailer } from '../src/mail/mailer.js'
import { createRealtimeHub, notifyOnly } from '../src/realtime/hub.js'
import { seedDevDatabase } from './dev-seed/seed.js'

const { E2E_KEY: key, E2E_DB_PORT: port } = process.env
if (!key || !/^[a-f0-9]{32}$/.test(key) || !port || !/^\d{1,5}$/.test(port)) throw Error('Use pnpm test:e2e')
const seed = process.argv[2] === 'seed'
const database = seed ? 'e2e' : 'restored'
const env = loadEnv({
  NODE_ENV: 'test', AUTH_SECRET: randomUUID(),
  DATABASE_URL: `postgres://pebble:${key}@127.0.0.1:${port}/${database}_${key}`,
  APP_URL: 'http://127.0.0.1:6312', CORS_ORIGINS: 'http://127.0.0.1:6310',
})
await migrate(env.DATABASE_URL)
const { db, pool } = createDb(env.DATABASE_URL)
const mailer = captureMailer()
const auth = createAuth({ env, db, mailer })
if (seed) {
  await seedDevDatabase({ db, auth, realtime: notifyOnly })
  await db.insert(events).values(['Music', 'Food'].map(category => ({
    source: 'fictional', externalId: category, category, title: category + ' club',
    description: 'Meet in the fictional courtyard.', startsAt: new Date(Date.now() + 86400000),
  })))
  await pool.end()
  console.log('Seeded disposable accounts, conversations and events.')
} else {
  const realtime = await createRealtimeHub({ db, databaseUrl: env.DATABASE_URL, auth, origins: allowedOrigins(env) })
  const jobs = createJobRunner(env.DATABASE_URL, { schedules: false })
  const deps = { env, db, mailer, auth, realtime, jobs, geocoder: cannedGeocoder() }
  await jobs.start(allJobs(deps))
  const server = serve({ fetch: createApp(deps).fetch, hostname: '127.0.0.1', port: 6311 }) as Server
  realtime.attach(server)
}
