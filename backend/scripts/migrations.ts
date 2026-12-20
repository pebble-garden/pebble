// Keeps migrations/ in step with src/db/schema.ts. No command needs a database. Run them through
// the package scripts (db:check, db:generate, db:custom), which put drizzle-kit on the PATH.
//   check                   fails when the schema has changes that no migration contains
//   generate --name <name>  writes the migration for the schema's changes
//   custom --name <name>    starts a hand-written migration
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { generateDrizzleJson, generateMigration, type DrizzleSnapshotJSON } from 'drizzle-kit/api'
import * as schema from '../src/db/schema.js'

// On a terminal drizzle-kit asks whether a drop plus an add is a rename. It must never ask here.
process.stdin.isTTY = false

const folder = new URL('../migrations/', import.meta.url)
const byHand = 'Write that migration by hand: pnpm --filter @pebble/backend db:custom --name <name>'

function drizzleKit(...args: string[]) {
  execFileSync('drizzle-kit', args, { stdio: ['ignore', 'inherit', 'inherit'] })
}

function latest() {
  const journal = JSON.parse(readFileSync(new URL('meta/_journal.json', folder), 'utf8')) as { entries: Array<{ tag: string }> }
  const tags = journal.entries.map(entry => entry.tag)
  const path = new URL(`meta/${tags.at(-1)!.split('_')[0]}_snapshot.json`, folder)
  return { tags, path, snapshot: JSON.parse(readFileSync(path, 'utf8')) as DrizzleSnapshotJSON }
}

/** The SQL drizzle-kit would generate for the schema now, or null when it would have to ask. */
async function pending() {
  const { snapshot } = latest()
  try {
    return await generateMigration(snapshot, generateDrizzleJson(schema, snapshot.id))
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Interactive prompts require a TTY')) return null
    throw error
  }
}

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

async function check() {
  drizzleKit('check')
  const files = readdirSync(folder).filter(name => name.endsWith('.sql')).map(name => name.slice(0, -4)).sort()
  const { tags } = latest()
  if (files.join() !== tags.join()) {
    fail(`migrations/*.sql and migrations/meta/_journal.json list different migrations.\n  files:   ${files.join(', ')}\n  journal: ${tags.join(', ')}\nCreate migrations only with db:generate or db:custom.`)
  }
  const statements = await pending()
  if (statements === null) fail(`The schema renames or replaces something, which drizzle-kit cannot generate without asking.\n${byHand}`)
  if (statements.length) {
    fail(`The schema has changes that no migration contains:\n\n${statements.join('\n')}\n\nGenerate one: pnpm --filter @pebble/backend db:generate --name <name>`)
  }
  console.log('The schema and the migrations are in sync.')
}

async function generate(args: string[]) {
  // Asked for a rename without a terminal, drizzle-kit prints an error and still exits 0.
  if ((await pending()) === null) fail(`The schema renames or replaces something, which drizzle-kit would have to ask about.\n${byHand}`)
  drizzleKit('generate', ...args)
}

async function custom(args: string[]) {
  const statements = await pending()
  if (statements?.length) fail(`drizzle-kit can generate these schema changes, so generate them first (db:generate):\n\n${statements.join('\n')}`)
  drizzleKit('generate', '--custom', ...args)
  if (statements === null) {
    // drizzle-kit gives a custom migration a copy of the previous snapshot. The schema is ahead of
    // it here, so record the schema as the state this migration's SQL has to produce.
    const { path, snapshot } = latest()
    writeFileSync(path, JSON.stringify(generateDrizzleJson(schema, snapshot.prevId), null, '\t'))
    console.log('The schema differs from the previous migration in a way drizzle-kit cannot generate.\nWrite the SQL that makes that change (for example `alter table … rename column … to …`), then run db:check.')
  }
}

const [command, ...args] = process.argv.slice(2)
if (command === 'check') await check()
else if (command === 'generate') await generate(args)
else if (command === 'custom') await custom(args)
else fail('Usage: tsx scripts/migrations.ts check | generate --name <name> | custom --name <name>')
