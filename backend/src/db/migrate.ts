import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const directory = fileURLToPath(new URL('../../migrations/', import.meta.url))

/** Applies every not-yet-applied `migrations/*.sql` file in name order, each in its own transaction. */
export async function migrate(connectionString: string, log: (line: string) => void = () => {}) {
  const client = new pg.Client({ connectionString })
  await client.connect()
  try {
    await client.query('select pg_advisory_lock(hashtext($1))', ['pebble.migrate'])
    await client.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())')
    const applied = new Set((await client.query<{ name: string }>('select name from schema_migrations')).rows.map(row => row.name))
    const files = (await readdir(directory)).filter(name => name.endsWith('.sql')).sort()
    for (const name of files) {
      if (applied.has(name)) continue
      const sql = await readFile(new URL(name, `file://${directory}`), 'utf8')
      await client.query('begin')
      try {
        await client.query(sql)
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
