export const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://pebble:pebble@127.0.0.1:54329/pebble'
export const TEST_DB_NAME = 'pebble_test'

export function testDatabaseUrl() {
  const url = new URL(ADMIN_URL)
  url.pathname = `/${TEST_DB_NAME}`
  return url.toString()
}
