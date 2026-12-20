import { createAuth } from '../../src/auth/auth.js'
import { createDb } from '../../src/db/index.js'
import { migrate } from '../../src/db/migrate.js'
import { loadEnv } from '../../src/env.js'
import { consoleMailer } from '../../src/mail/mailer.js'
import { notifyOnly } from '../../src/realtime/hub.js'
import { DEV_PASSWORD, PEOPLE, SeedRefused, emailOf, seedDevDatabase } from './seed.js'

// pnpm --filter @pebble/backend seed:dev: fills the empty database in DATABASE_URL with made-up people.

const env = loadEnv()
if (env.NODE_ENV === 'production') throw new Error('The development seed never runs with NODE_ENV=production.')
await migrate(env.DATABASE_URL)
const { db, pool } = createDb(env.DATABASE_URL, 2)
try {
  await seedDevDatabase({ db, realtime: notifyOnly, auth: createAuth({ env, db, mailer: consoleMailer() }) })
  console.log(`Seeded ${PEOPLE.length} people. Sign in as ${PEOPLE.map(person => emailOf(person.handle)).join(', ')} with the password ${DEV_PASSWORD}.`)
  console.log('ada is connected to ben, has a request from cleo, has blocked dan, and has a Garden.')
} catch (error) {
  if (!(error instanceof SeedRefused)) throw error
  console.error(error.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
