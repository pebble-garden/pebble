import { sql } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { createDb } from '../src/db/index.js'
import { createHarness } from './harness.js'

const h = createHarness()

describe('createDb', () => {
  // What a switch of the database's leader does to every connection, idle ones included.
  it('keeps serving after the server closes a pooled connection while it is idle', async () => {
    const { db, pool } = createDb(h.env.DATABASE_URL, 1)
    try {
      const { rows: [before] } = await db.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)
      await h.db.execute(sql`select pg_terminate_backend(${before!.pid})`)
      await vi.waitFor(() => expect(pool.totalCount).toBe(0))
      const { rows: [after] } = await db.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)
      expect(after!.pid).not.toBe(before!.pid)
    } finally {
      await pool.end()
    }
  })
})
