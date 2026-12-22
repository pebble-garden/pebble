import pg from 'pg'
import { expect, it } from 'vitest'
import { migrate, pendingMigrations } from '../src/db/migrate.js'
import { testDatabaseUrl } from './db-url.js'

it('upgrades the legacy ledger and rejects drift and missing files', async () => {
  const url = testDatabaseUrl()
  const db = new pg.Client({ connectionString: url })
  await db.connect()
  try {
    await db.query("update schema_migrations set sha256 = null where name = '0000_init.sql'")
    await migrate(url)
    expect(await pendingMigrations(url)).toEqual([])
    const { rows } = await db.query("select sha256 from schema_migrations where name = '0000_init.sql'")
    expect(rows[0].sha256).toMatch(/^[a-f0-9]{64}$/)
    await db.query("update schema_migrations set sha256 = 'changed' where name = '0000_init.sql'")
    await expect(migrate(url)).rejects.toThrow(/Changed applied/)
    await db.query("update schema_migrations set sha256 = $1 where name = '0000_init.sql'", [rows[0].sha256])
    await db.query("insert into schema_migrations (name) values ('missing.sql')")
    await expect(pendingMigrations(url)).rejects.toThrow(/Missing applied/)
  } finally {
    await db.query("delete from schema_migrations where name = 'missing.sql'")
    await db.query("update schema_migrations set sha256 = null where sha256 = 'changed'")
    await db.end()
  }
})
