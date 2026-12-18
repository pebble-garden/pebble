# Pebble API

Hono + Postgres 17/PostGIS + pg-boss. The plan and the decisions behind it are in
[docs/REBUILD.md](../docs/REBUILD.md) and [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md).

## Database

Drizzle ORM on node-postgres. **The Drizzle schema is the only description of the tables**: the
types come from it and so do the migrations.

- A module declares its tables in `src/<module>/schema.ts`, with explicit snake_case column names:
  `createdAt: timestamp('created_at', { withTimezone: true })`.
- `src/db/schema.ts` re-exports every module's schema. A new module adds one line there.
- `src/db/index.ts` exports the handles: `Db` (the pool), `Tx` (an open transaction) and
  `Queryable` (either). A function that only runs queries takes a `Queryable`, so callers decide
  whether it joins their transaction.
- Every table that belongs to a user references `users.id` with `onDelete: 'cascade'`.

### Changing the schema

```sh
pnpm --filter @pebble/backend db:generate --name add_profiles   # after editing a schema.ts
pnpm --filter @pebble/backend db:check                          # what CI runs; needs no database
```

`db:generate` writes `migrations/NNNN_<name>.sql` and updates drizzle-kit's bookkeeping in
`migrations/meta/`. Read the SQL, then commit the SQL and `meta/` together. Never edit `meta/` by
hand and never add a `.sql` file by hand: `db:check` fails when the files, the journal and the
schema disagree.

Two rules:

1. **drizzle-kit never runs interactively.** Use the package scripts, which never let it prompt.
   `drizzle-kit push` is not part of the workflow: a database changes only through a committed
   migration.
2. **What drizzle-kit would have to ask about, you write by hand.** A rename looks to it like a
   drop plus an add, so `db:generate` and `db:check` stop and tell you to use `db:custom`.

`db:custom` starts a hand-written migration:

```sh
pnpm --filter @pebble/backend db:custom --name enable_postgis
```

It creates an empty `migrations/NNNN_<name>.sql` for you to fill in. Use it for:

- **Data migrations and whatever drizzle-kit cannot express** (extensions, PostGIS, custom
  indexes). Leave the schema as it is, run `db:custom`, write the SQL. For an extension, do this
  *before* adding the columns that need it, so the extension's migration sorts first.
- **Renames.** Rename in the schema first, then run `db:custom`: it records the schema as the
  state after the migration, and you write the SQL that gets there
  (`alter table "x" rename column "a" to "b";`). Nothing compares that SQL with the schema for
  you, so run the tests that use the table.

`db:custom` refuses to run while the schema has changes that `db:generate` can write: generate
those first.

Migrations form one chain, so two branches that each added one conflict in `migrations/meta/`.
When merging, take the other branch's `migrations/meta/` as it is, delete the `.sql` files that
only your branch added, and run `db:generate` again. Re-create a hand-written one with `db:custom`
and paste its SQL back.

### How migrations are applied

`src/db/migrate.ts` applies `migrations/*.sql` in name order, when the server starts and from
`pnpm --filter @pebble/backend migrate`. Each file runs in its own transaction and is recorded in
`schema_migrations`; an advisory lock keeps two instances from migrating at once. Generated files
separate statements with `--> statement-breakpoint`; hand-written files do not need it.

Nothing is deployed yet, so a migration that has not been merged may still be deleted and
generated again. Once it has run anywhere that matters, add a new one instead.

### Queries

Use the query builder, with tables and operators imported by name:

```ts
import { and, eq, sql } from 'drizzle-orm'
import type { Queryable } from '../db/index.js'
import { users } from '../auth/schema.js'

export async function findUser(db: Queryable, id: string) {
  const [user] = await db.select().from(users).where(eq(users.id, id))
  return user   // undefined when there is no such row
}
```

- **Transactions:** `await db.transaction(async tx => { … })`. Throwing rolls back. Inside one,
  use `tx` for every query; a query on `db` runs outside it. Calling `.transaction()` on a `Tx`
  opens a savepoint, so a function may do so without knowing whether its caller already has one.
- **Row locks:** `.for('update')` or `.for('share')` at the end of a select, inside a
  transaction. `{ skipLocked: true }` and `{ noWait: true }` are options.
- **Advisory locks** (serialize work on a key that is not a row, such as a pair of users):
  ``await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`)``. The lock ends with
  the transaction.
- **Database time and expressions:** `sql` fragments work wherever a value does, for example
  ``.set({ updatedAt: sql`now()` })``. Interpolated values become parameters; interpolated
  columns and tables become quoted identifiers.
- **Raw SQL** when the builder cannot say it (PostGIS, window functions, `on conflict` with
  expressions): ``const { rows } = await db.execute<{ id: string, n: number }>(sql`select ${users.id} as id, count(*)::int as n from ${users} group by 1`)``.
  The row type is your claim, not checked. `bigint` and `count(*)` arrive as strings unless you
  cast them (`::int`).
- **Realtime:** `realtime.publish(tx, userIds, event)` inside the transaction that made the
  change; it is delivered only if that transaction commits.

## Auth

[Better Auth](https://better-auth.com) serves every route under `/api/auth`: email and password
with a required confirmation, password reset, email change, Google sign-in and sessions.
`src/auth/auth.ts` is all of its configuration and `src/auth/routes.ts` mounts it behind our
rate limits. Its four tables (`users`, `sessions`, `accounts`, `verifications`) are declared in
`src/auth/schema.ts` and migrated like every other table; it never changes the database itself.

- **In a feature,** put `requireUser` (`src/auth/middleware.ts`) in front of the route and read
  `c.var.user`, which is `{ id, sessionId }`. Without a live session the request ends with the
  standard 401. A feature needs nothing else from auth except the `users` table for its foreign
  keys and `deleteUser` (`src/auth/store.ts`) to remove an account.
- **A session** is a row in `sessions`. The web app carries it as an HttpOnly cookie, because
  the API is served from the app's origin. The native app calls from another origin, so it
  keeps the token from the `set-auth-token` response header and sends it as
  `Authorization: Bearer`. A session lasts 30 days from the last time the client fetched it
  from `/api/auth/get-session`; `requireUser` and the realtime socket read it without
  extending it.
- **Because a cookie is enough to authenticate,** `src/app.ts` refuses any write whose `Origin`
  header is not the app's or one of `CORS_ORIGINS`. Keep state changes out of `GET` routes.
- **A ban** is a time in `users.banned_until`. Until then the user cannot sign in, and the
  sessions they have stop working everywhere, sockets included.
- **Mail links** point at pages of the web app, which then call the API (see `appLink` in
  `auth.ts`). No address gets more than five auth mails an hour.
- **The property names** in `src/auth/schema.ts` are Better Auth's field names. Column names,
  indexes and constraints are ours to change; a renamed property breaks its queries. After
  upgrading Better Auth, run the tests: it checks on the first request that the schema has the
  fields it needs.

## Tests

`pnpm test:backend` creates one database per checkout on the Postgres in `TEST_DATABASE_ADMIN_URL`
(default `postgres://pebble:pebble@127.0.0.1:54329/pebble`), applies the migrations, and truncates
every table in the schema before each test. `createHarness()` in `test/harness.ts` gives a test
file its app, database handle, captured mail and signed-in users: `await h.user()` returns
`{ id, email, token }` for a confirmed user, and `h.request(method, path, { token, body })` calls
the API as that user.
