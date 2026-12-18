import { defineConfig } from 'drizzle-kit'

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './migrations',
  // Generating and checking migrations never connects. Only commands that read a database
  // (studio, pull) use the URL, and the filters keep them away from pg-boss's `pgboss` schema,
  // PostGIS's own tables and views, and the migration runner's bookkeeping.
  dbCredentials: { url: process.env.DATABASE_URL ?? '' },
  schemaFilter: ['public'],
  extensionsFilters: ['postgis'],
  tablesFilter: ['!schema_migrations'],
})
