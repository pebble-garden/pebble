import pg from 'pg'
import { migrate } from '../src/db/migrate.js'
import { ADMIN_URL, TEST_DB_NAME as NAME, testDatabaseUrl } from './db-url.js'


/** Recreates the test database from migrations once per run. */
export default async function setup() {
  const admin = new pg.Client({ connectionString: ADMIN_URL })
  try {
    await admin.connect()
  } catch (error) {
    throw new Error(`Cannot reach Postgres at ${ADMIN_URL}. Run \`pnpm --filter @pebble/backend services up\` first.`, { cause: error })
  }
  await admin.query(`drop database if exists ${NAME} with (force)`)
  await admin.query(`create database ${NAME}`)
  await admin.end()
  await migrate(testDatabaseUrl())
}
