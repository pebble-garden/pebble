import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const directory = fileURLToPath(new URL('../../migrations/', import.meta.url))
// drizzle-kit separates the statements of a generated migration with this marker.
const BREAKPOINT = '--> statement-breakpoint'

const migrationFiles = async () => (await readdir(directory)).filter(name => name.endsWith('.sql')).sort()

/** The migrations not yet applied to the database, in name order. */
export async function pendingMigrations(connectionString: string) {
  const client = new pg.Client({ connectionString })
  await client.connect()
  try {
    const [{ tracked }] = (await client.query<{ tracked: boolean }>("select to_regclass('schema_migrations') is not null as tracked")).rows as [{ tracked: boolean }]
    const applied = new Set(tracked ? (await client.query<{ name: string }>('select name from schema_migrations')).rows.map(row => row.name) : [])
    return (await migrationFiles()).filter(name => !applied.has(name))
  } finally {
    await client.end()
  }
}

/**
 * Applies every not-yet-applied `migrations/*.sql` file in name order, each in its own
 * transaction. An advisory lock keeps two instances from migrating at the same time.
 */
export async function migrate(connectionString: string, log: (line: string) => void = () => {}) {
  const client = new pg.Client({ connectionString })
  await client.connect()
  try {
    await client.query('select pg_advisory_lock(hashtext($1))', ['pebble.migrate'])
    await client.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())')
    const applied = new Set((await client.query<{ name: string }>('select name from schema_migrations')).rows.map(row => row.name))
    for (const name of await migrationFiles()) {
      if (applied.has(name)) continue
      const statements = (await readFile(new URL(name, `file://${directory}`), 'utf8')).split(BREAKPOINT)
      await client.query('begin')
      try {
        for (const statement of statements) if (statement.trim()) await client.query(statement)
        await client.query('insert into schema_migrations (name) values ($1)', [name])
        await client.query('commit')
        log(`applied ${name}`)
      } catch (error) {
        await client.query('rollback')
        throw new Error(`Migration ${name} failed: ${(error as Error).message}`, { cause: error })
      }
    }
  } finally {
    await client.query('select pg_advisory_unlock(hashtext($1))', ['pebble.migrate']).catch(() => {})
    await client.end()
  }
}
