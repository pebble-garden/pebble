import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const directory = fileURLToPath(new URL('../../migrations/', import.meta.url))
// drizzle-kit separates the statements of a generated migration with this marker.
const BREAKPOINT = '--> statement-breakpoint'

const migrationFiles = async () => (await readdir(directory)).filter(name => name.endsWith('.sql')).sort()

// Only these migrations shipped before checksums. Never infer a legacy digest
// from a potentially edited checkout during the first upgrade.
const legacy: Record<string, string> = {
  '0000_init.sql': '2836a7f0cf25355c296396dbc417added252d6b8ce20aae2446591e63617d10a',
  '0001_postgis.sql': 'ea1901f4627b9d23d020e7d8de9acc10d45ca7d3f2176231424b54308036e006',
  '0002_domains.sql': '79268abea5b20b48ce11760db53ca451fe74f601b851bacf3e5470afbbbb1c4e',
  '0003_settings_drop_plans.sql': 'd087da88da6820902040dd966f05d7f6b43ab64637126e0b59b322b8b758531c',
  '0004_photos_bytes_in_postgres.sql': '9352b7093207e5bb7ea54de9e789ef275e5fcc49bb349dfb33d40219e71f2558',
  '0005_users_banned_until_finite.sql': '7a35192ed4193c7844fe8ab18074d36dc499b093fa2351cd148769eca4d5f3d8',
}

async function plan(client: pg.Client, backfill: boolean) {
  const tracked = (await client.query("select to_regclass('schema_migrations') is not null as tracked")).rows[0].tracked
  const applied = new Map<string, string | null>()
  if (tracked) {
    // Read both the old and new ledger formats, including from read-only tools.
    const result = await client.query<{ name: string, digest: string | null }>(
      "select name, to_jsonb(m)->>'sha256' as digest from schema_migrations m")
    for (const row of result.rows) applied.set(row.name, row.digest)
  }
  const pending = []
  for (const name of await migrationFiles()) {
    const source = await readFile(new URL(name, `file://${directory}`), 'utf8')
    const digest = createHash('sha256').update(source).digest('hex')
    if (legacy[name] && legacy[name] !== digest) throw new Error(`Changed legacy migration: ${name}`)
    if (!applied.has(name)) {
      pending.push({ name, source, digest })
      continue
    }
    if ((applied.get(name) ?? legacy[name]) !== digest) throw new Error(`Changed applied migration: ${name}`)
    if (backfill && !applied.get(name)) {
      await client.query('update schema_migrations set sha256 = $1 where name = $2', [digest, name])
    }
    applied.delete(name)
  }
  if (applied.size) throw new Error(`Missing applied migrations: ${[...applied.keys()].join(', ')}`)
  return pending
}

export async function pendingMigrations(connectionString: string) {
  const client = new pg.Client({ connectionString })
  await client.connect()
  try {
    return (await plan(client, false)).map(file => file.name)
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
    await client.query('alter table schema_migrations add column if not exists sha256 text')
    for (const { name, source, digest } of await plan(client, true)) {
      const statements = source.split(BREAKPOINT)
      await client.query('begin')
      try {
        for (const statement of statements) if (statement.trim()) await client.query(statement)
        await client.query('insert into schema_migrations (name, sha256) values ($1, $2)', [name, digest])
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
