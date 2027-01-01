# Database

Read the database sections of `backend/README.md`. Change the Drizzle schema and generate a new migration for schema changes. Existing SQL migrations are append-only.

Run `pnpm --filter @pebble/backend db:check` and test against disposable Postgres. Keep migration history and restore procedures intact.
