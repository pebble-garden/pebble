#!/usr/bin/env node
// Starts (or reuses) local Postgres + PostGIS and Mailpit containers with Docker or Podman.
//   node scripts/services.mjs up | down | status
import { execFileSync, spawnSync } from 'node:child_process'

const engine = ['podman', 'docker'].find(bin => spawnSync(bin, ['--version'], { stdio: 'ignore' }).status === 0)
if (!engine) {
  console.error('Install Docker or Podman to run local services.')
  process.exit(1)
}

const services = [
  {
    name: 'pebble-db',
    image: 'docker.io/postgis/postgis:17-3.5',
    args: ['-e', 'POSTGRES_USER=pebble', '-e', 'POSTGRES_PASSWORD=pebble', '-e', 'POSTGRES_DB=pebble', '-p', '127.0.0.1:54329:5432', '-v', 'pebble-db:/var/lib/postgresql/data'],
    ready: ['exec', 'pebble-db', 'pg_isready', '-U', 'pebble', '-h', '127.0.0.1'],
  },
  {
    // Catches outgoing mail: web UI at http://127.0.0.1:8025
    name: 'pebble-mail',
    image: 'docker.io/axllent/mailpit:v1.27',
    args: ['-p', '127.0.0.1:1025:1025', '-p', '127.0.0.1:8025:8025'],
  },
]

const run = (...args) => spawnSync(engine, args, { encoding: 'utf8' })
const state = name => run('inspect', '-f', '{{.State.Running}}', name)

const command = process.argv[2] ?? 'up'
if (command === 'up') {
  for (const service of services) {
    const current = state(service.name)
    if (current.status !== 0) execFileSync(engine, ['run', '-d', '--name', service.name, ...service.args, service.image], { stdio: 'inherit' })
    else if (current.stdout.trim() !== 'true') execFileSync(engine, ['start', service.name], { stdio: 'inherit' })
  }
  for (const service of services.filter(s => s.ready)) {
    for (let attempt = 0; run(...service.ready).status !== 0; attempt++) {
      if (attempt > 60) { console.error(`${service.name} did not become ready`); process.exit(1) }
      await new Promise(resolve => setTimeout(resolve, 500))
    }
  }
  console.log('Postgres: postgres://pebble:pebble@127.0.0.1:54329/pebble  Mail UI: http://127.0.0.1:8025')
} else if (command === 'down') {
  for (const service of services) run('stop', service.name)
} else if (command === 'status') {
  for (const service of services) console.log(`${service.name}: ${state(service.name).stdout.trim() === 'true' ? 'running' : 'stopped'}`)
} else {
  console.error('Usage: node scripts/services.mjs up | down | status')
  process.exit(1)
}
