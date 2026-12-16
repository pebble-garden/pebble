import { parseArgs } from 'node:util'
import { loadEnv } from 'vite'
import { psql, verifiedStack } from './demo-seed/local.js'

// Fills the local database with real upcoming SB Engaged events, the same way hosted
// cron does every hour. Hosted scheduling refuses local URLs, so locally this is manual.
const options = parseArgs({ options: { photos: { type: 'boolean' } }, args: process.argv.slice(2).filter(value => value !== '--') }).values

function sql(source: string) {
  const result = psql(['-X', '-qAt', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1'], source)
  if (result.status !== 0) throw new Error('Local event source SQL failed; no credentials printed')
  return result.stdout.trim()
}

async function call(base: string, token: string, name: string, body: unknown) {
  const response = await fetch(`${base}/functions/v1/${name}`, {
    method: 'POST', signal: AbortSignal.timeout(180_000),
    headers: { 'Content-Type': 'application/json', 'x-ingest-token': token }, body: JSON.stringify(body),
  })
  const result = await response.json().catch(() => null)
  if (!response.ok) throw new Error(`${name} failed (${response.status}: ${result?.error ?? 'no detail'}). Is pnpm dev running with its functions part?`)
  return result
}

async function main() {
  const stack = verifiedStack('Verified local Supabase for this worktree required. Run pnpm dev first.')
  const token = { ...loadEnv('development', process.cwd(), ''), ...process.env }.INGEST_TOKEN
  if (!token) throw new Error('INGEST_TOKEN is missing from .env (see .env.example).')

  // Producer mode scrapes the public SB Engaged site directly. The export token is only
  // sent in mirror mode, so a random local placeholder satisfies the runtime check.
  sql(`do $$ begin if current_database()<>'postgres' or current_user<>'postgres' then raise exception 'Local operator required';end if;end $$;
  update ingestion_private.sbengaged_control set mode='producer' where singleton and mode<>'producer';
  select vault.create_secret(encode(extensions.gen_random_bytes(24),'hex'),'pebble_sbengaged_export_token','Local placeholder; producer mode never sends it')
  where not exists(select 1 from vault.secrets where name='pebble_sbengaged_export_token');`)

  const run = await call(stack.apiUrl, token, 'ingest-sbengaged', { mode: 'full', dryRun: false })
  console.log(`Imported ${run.storage.upserted} upcoming events (${run.window.startsAt.slice(0, 10)} to ${run.window.endsAt.slice(0, 10)}); removed ${run.cleanup?.removed ?? 0} expired.`)
  const pending = () => Number(sql(`select count(*) from ingestion_private.sbengaged_photos where outcome='pending';`))
  if (!options.photos) {
    console.log(`${pending()} posters pending. Add --photos to fetch them (10 every 5 minutes, the source's rate limit).`)
    return
  }
  for (let left = pending(); left > 0; left = pending()) {
    const cycle = await call(stack.apiUrl, token, 'enrich-sbengaged', {})
    if (cycle.processed) console.log(`Fetched ${cycle.processed} posters; ${pending()} pending.`)
    if (pending() > 0) await new Promise(resolve => setTimeout(resolve, 5 * 60_000 + 5_000))
  }
  console.log('All posters fetched.')
}

main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exit(1) })
