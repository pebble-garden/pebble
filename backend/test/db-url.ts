import { createHash } from 'node:crypto'

export const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://pebble:pebble@127.0.0.1:54329/pebble'
// One test database per checkout, so several worktrees can run their suites at the same time.
export const TEST_DB_NAME = `pebble_test_${createHash('sha256').update(process.cwd()).digest('hex').slice(0, 10)}`

export function testDatabaseUrl() {
  const url = new URL(ADMIN_URL)
  url.pathname = `/${TEST_DB_NAME}`
  return url.toString()
}
