import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { resolveDeployment } from '../scripts/resolve-deployment.mjs'
import { deploymentConfiguration, validateFrontendConfiguration } from '../scripts/configure-deployment.mjs'
import { reviewedMigrationFlags } from '../scripts/push-reviewed-migrations.mjs'
import { EDGE_FUNCTIONS, UNDEPLOYED_FUNCTIONS, runStage, stageSteps } from '../scripts/deploy-stages.mjs'

const stageEnv = { DEPLOY_ENVIRONMENT: 'sandbox', SUPABASE_PROJECT_REF: 'wixdiotkntapwrbibaom' }

test('every Edge Function is either deployed or deliberately excluded', () => {
  const functions = readdirSync('supabase/functions', { withFileTypes: true }).filter(entry => entry.isDirectory() && !entry.name.startsWith('_')).map(entry => entry.name).sort()
  assert.deepEqual([...EDGE_FUNCTIONS, ...UNDEPLOYED_FUNCTIONS].sort(), functions)
  assert.ok(!EDGE_FUNCTIONS.includes('ingest-ticketmaster'), 'Ticketmaster ingestion is not deployed')
})

test('release stages run backend then services in dependency order for each environment', () => {
  const run = (stage, env) => { const calls = []; runStage(stage, env, (command, args) => calls.push([command, ...args].join(' '))); return calls }
  const backend = run('backend', stageEnv)
  assert.deepEqual(backend.slice(0, EDGE_FUNCTIONS.length), EDGE_FUNCTIONS.map(name => `pnpm exec supabase functions deploy ${name} --project-ref wixdiotkntapwrbibaom --use-api`))
  assert.deepEqual(backend.slice(EDGE_FUNCTIONS.length), ['node scripts/push-reviewed-migrations.mjs --yes', 'node scripts/deploy-product-schema.mjs', 'pnpm hosting:configure', 'node scripts/configure-sbengaged-sync.mjs'])
  assert.deepEqual(run('services', stageEnv), ['sh scripts/deploy-api.sh', 'node scripts/deploy-workers.mjs', 'node scripts/deploy-dining-schedules.mjs'])
  assert.deepEqual(stageSteps('services', stageEnv), stageSteps('services', { DEPLOY_ENVIRONMENT: 'production' }), 'Both environments run the same service steps')
  const partial = []
  assert.throws(() => runStage('services', { DEPLOY_ENVIRONMENT: 'production' }, (command, args) => { partial.push(args[0]); if (partial.length === 2) throw new Error('worker failed') }), /worker failed/)
  assert.deepEqual(partial, ['scripts/deploy-api.sh', 'scripts/deploy-workers.mjs'], 'A failed step stops later steps')
  for (const env of [{}, { DEPLOY_ENVIRONMENT: 'staging' }]) assert.throws(() => stageSteps('services', env), /production or sandbox/)
  assert.throws(() => stageSteps('backend', { DEPLOY_ENVIRONMENT: 'sandbox' }), /SUPABASE_PROJECT_REF/)
  assert.throws(() => stageSteps('hosting', stageEnv), /backend or services/)
  const release = readFileSync('.github/workflows/release.yml', 'utf8')
  assert.ok(!release.includes('functions deploy'), 'Edge Functions are listed only in deploy-stages.mjs')
  const order = ['push-reviewed-migrations.mjs --dry-run', 'deploy-stages.mjs backend', 'deploy-stages.mjs services', 'pnpm test:hosted'].map(step => release.indexOf(step))
  assert.ok(order.every((index, i) => index > 0 && (i === 0 || index > order[i - 1])), 'preview, backend, services, smoke')
})

test('preview and apply use the same reviewed migration ordering guard', () => {
  const workflow = readFileSync('.github/workflows/release.yml', 'utf8')
  const commands = workflow.split('\n').filter(line => line.includes('node scripts/push-reviewed-migrations.mjs'))
  assert.deepEqual(commands.map(line => line.trim()), ['node scripts/push-reviewed-migrations.mjs --dry-run'])
  const apply = stageSteps('backend', stageEnv).map(([, , args]) => args.join(' ')).filter(args => args.startsWith('scripts/push-reviewed-migrations.mjs'))
  assert.deepEqual(apply, ['scripts/push-reviewed-migrations.mjs --yes'])
  const head = '20261114010000 | 20261114010000 | time'
  assert.deepEqual(reviewedMigrationFlags(`${head}\n20261115010000 | | time`), [])
  assert.deepEqual(reviewedMigrationFlags(head), [])
  assert.throws(() => reviewedMigrationFlags(`${head}\n20261113010000 | | time`), /out-of-order/)
  assert.throws(() => reviewedMigrationFlags('| 20261114010000 | time'))
  assert.throws(() => reviewedMigrationFlags('unrecognized output'))
})

test('dining and onboarding can follow the previous dev database without an ordering exception', () => {
  const versions = readdirSync('supabase/migrations').filter(name => name.endsWith('.sql'))
  for (const pending of ['_dining_menu_ingestion.sql', '_progressive_onboarding.sql']) {
    const firstPending = versions.find(name => name.endsWith(pending))
    assert.ok(firstPending)
    const ledger = versions.map(name => {
      const version = name.split('_')[0]
      return `${version} | ${name < firstPending ? version : ''} | time`
    }).join('\n')
    assert.deepEqual(reviewedMigrationFlags(ledger), [])
  }
})

test('main pushes deploy production; dev pushes deploy sandbox; manual sources belong to the destination branch', () => {
  const directory = mkdtempSync(join(tmpdir(), 'pebble-deployment-'))
  const git = args => execFileSync('git', ['-C', directory, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_AUTHOR_NAME: 'Deployment check', GIT_AUTHOR_EMAIL: 'check@example.test', GIT_COMMITTER_NAME: 'Deployment check', GIT_COMMITTER_EMAIL: 'check@example.test' },
  }).trim()
  try {
    git(['init', '--initial-branch=main'])
    git(['commit', '--allow-empty', '-m', 'main'])
    const main = git(['rev-parse', 'HEAD'])
    git(['update-ref', 'refs/remotes/origin/main', main])
    git(['checkout', '-b', 'dev'])
    git(['commit', '--allow-empty', '-m', 'dev'])
    const dev = git(['rev-parse', 'HEAD'])
    git(['update-ref', 'refs/remotes/origin/dev', dev])
    git(['checkout', '-b', 'feature/demo'])
    git(['commit', '--allow-empty', '-m', 'feature'])
    const feature = git(['rev-parse', 'HEAD'])
    git(['update-ref', 'refs/remotes/origin/feature/demo', feature])
    const env = { GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', DEPLOY_ENVIRONMENT: 'production', SOURCE_REF: main }
    assert.deepEqual(resolveDeployment(env, git), { sha: main, branch: 'main', environment: 'production' })
    assert.throws(() => resolveDeployment({ ...env, SOURCE_REF: feature }, git))
    assert.throws(() => resolveDeployment({ ...env, SOURCE_REF: 'main' }, git), /full commit SHA/)
    assert.throws(() => resolveDeployment({ ...env, GITHUB_REF: 'refs/heads/dev' }, git), /Production must use the workflow on main/)
    assert.throws(() => resolveDeployment({ ...env, SOURCE_REF: dev }, git))
    assert.throws(() => resolveDeployment({ ...env, DEPLOY_ENVIRONMENT: 'sandbox', SOURCE_REF: 'feature/demo' }, git), /full commit SHA/)
    assert.throws(() => resolveDeployment({ ...env, DEPLOY_ENVIRONMENT: 'sandbox', SOURCE_REF: feature }, git))
    const sandbox = resolveDeployment({ ...env, DEPLOY_ENVIRONMENT: 'sandbox', SOURCE_REF: '' }, git)
    assert.deepEqual(sandbox, { sha: dev, branch: 'dev', environment: 'sandbox' })
    assert.equal(resolveDeployment({ ...env, DEPLOY_ENVIRONMENT: 'sandbox', SOURCE_REF: 'dev', GITHUB_REF: 'refs/heads/dev' }, git).sha, dev)
    assert.equal(resolveDeployment({ ...env, DEPLOY_ENVIRONMENT: 'sandbox', SOURCE_REF: main }, git).sha, main, 'Manual rollback accepts an ancestor of dev')
    assert.throws(() => resolveDeployment({ ...env, DEPLOY_ENVIRONMENT: 'sandbox', SOURCE_REF: 'main' }, git), /full commit SHA/)
    const automatic = resolveDeployment({ GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', GITHUB_SHA: main, DEPLOY_ENVIRONMENT: 'sandbox' }, git)
    assert.deepEqual(automatic, { sha: main, branch: 'main', environment: 'production' })
    assert.deepEqual(resolveDeployment({ GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/dev', GITHUB_SHA: dev, DEPLOY_ENVIRONMENT: 'production' }, git), { sha: dev, branch: 'dev', environment: 'sandbox' })
    assert.throws(() => resolveDeployment({ GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/feature/demo', GITHUB_SHA: feature }, git), /workflow on main or dev/)
    assert.throws(() => resolveDeployment({ ...env, GITHUB_EVENT_NAME: 'pull_request' }, git), /Unsupported/)
    assert.throws(() => resolveDeployment({ ...env, DEPLOY_ENVIRONMENT: 'invalid' }, git), /Choose production or sandbox/)
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('dev and main PRs run CI, main accepts only dev, and releases reuse reviewed commits', () => {
  const workflow = name => readFileSync(`.github/workflows/${name}.yml`, 'utf8')
  assert.match(workflow('checks'), /pull_request:\n {4}branches: \[dev, main\]\n/)
  assert.match(workflow('android-checks'), /pull_request:\n {4}branches: \[dev\]\n/)
  assert.match(workflow('main-source'), /pull_request:\n {4}branches: \[main\]\n/)
  assert.ok(workflow('main-source').includes('[ "$HEAD_REF" != dev ] || [ "$HEAD_REPO" != "$REPO" ]'))
  const release = workflow('release')
  assert.match(release, /push:\n {4}branches: \[main, dev\]\n/)
  for (const removed of ['ci.yml', 'skip_checks', 'override_reason', '--check-current']) assert.ok(!release.includes(removed), removed)
  assert.ok(workflow('prepare').includes('cache-to: type=gha,scope=api,mode=max'), 'Release builds keep a cache readable from main and dev')
})

test('each environment uses only its own backend and Auth callbacks', () => {
  const env = {
    DEPLOY_ENVIRONMENT: 'sandbox', GCP_PROJECT_ID: 'example-project', GCP_REGION: 'us-east4', GAR_REPOSITORY: 'meet-people-sandbox',
    API_SERVICE: 'pebble-api-sandbox', API_RUNTIME_ACCOUNT: 'pebble-api-sandbox@example-project.iam.gserviceaccount.com', API_SECRET: 'pebble-supabase-service-role-sandbox',
    WORKER_JOB: 'pebble-event-group-worker-sandbox', WORKER_RUNTIME_ACCOUNT: 'pebble-worker-sandbox@example-project.iam.gserviceaccount.com',
    FIREBASE_WEB_SITE_ID: 'cse416-meet-people-sandbox', FIREBASE_MOBILE_SITE_ID: 'cse416-meet-people-dev',
    SUPABASE_PROJECT_REF: 'wixdiotkntapwrbibaom', SUPABASE_URL: 'https://wixdiotkntapwrbibaom.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'test-public-key',
  }
  const config = deploymentConfiguration(env)
  assert.ok(config.auth.includes('site_url = "https://web.dev.pebble.garden"'))
  assert.ok(config.auth.includes('com.cse416.meetpeople://app/auth/callback**'))
  assert.ok(config.auth.includes('com.cse416.meetpeople://app/reset-password**'))
  assert.ok(config.auth.includes('com.cse416.meetpeople.dev://app/auth/callback**'))
  assert.ok(config.auth.includes('com.cse416.meetpeople.dev://app/reset-password**'))
  for (const domain of ['web.dev.pebble.garden', 'mobile.dev.pebble.garden']) {
    assert.ok(config.auth.includes(`https://${domain}/auth/callback**`))
    assert.ok(config.auth.includes(`https://${domain}/reset-password**`))
  }
  assert.ok(!config.auth.includes('https://pebble.garden/'))
  for (const site of [env.FIREBASE_WEB_SITE_ID, env.FIREBASE_MOBILE_SITE_ID]) {
    assert.ok(config.auth.includes(`https://${site}.web.app/auth/callback**`))
    assert.ok(config.auth.includes(`https://${site}.web.app/reset-password**`))
  }
  assert.throws(() => deploymentConfiguration({ ...env, SUPABASE_PROJECT_REF: 'wacgxhsdhrqigrmqaonc', SUPABASE_URL: 'https://wacgxhsdhrqigrmqaonc.supabase.co' }), /production database/)
  assert.throws(() => deploymentConfiguration({ ...env, SUPABASE_PROJECT_REF: 'abcdefghijklmnopqrst', SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co' }), /pebble-sandbox/)
  assert.throws(() => deploymentConfiguration({ ...env, FIREBASE_WEB_SITE_ID: 'cse416-meet-people' }), /production site/)
  assert.throws(() => deploymentConfiguration({ ...env, FIREBASE_MOBILE_SITE_ID: 'cse416-meet-people' }), /production site/)
  assert.throws(() => deploymentConfiguration({ ...env, FIREBASE_MOBILE_SITE_ID: 'cse416-meet-people-mobile' }), /production site/)
  assert.throws(() => deploymentConfiguration({ ...env, FIREBASE_MOBILE_SITE_ID: env.FIREBASE_WEB_SITE_ID }), /distinct/)
  assert.throws(() => deploymentConfiguration({ ...env, FIREBASE_MOBILE_SITE_ID: undefined }))
  assert.throws(() => deploymentConfiguration({ ...env, API_SECRET: 'pebble-supabase-service-role' }))
  const production = deploymentConfiguration({
    ...env, DEPLOY_ENVIRONMENT: 'production', API_SERVICE: 'pebble-api', API_SECRET: 'pebble-supabase-service-role',
    API_RUNTIME_ACCOUNT: 'pebble-api@example-project.iam.gserviceaccount.com', WORKER_JOB: 'pebble-event-group-worker',
    WORKER_RUNTIME_ACCOUNT: 'pebble-event-group-worker@example-project.iam.gserviceaccount.com',
    FIREBASE_WEB_SITE_ID: 'cse416-meet-people', FIREBASE_MOBILE_SITE_ID: 'cse416-meet-people-mobile', SUPABASE_PROJECT_REF: 'wacgxhsdhrqigrmqaonc', SUPABASE_URL: 'https://wacgxhsdhrqigrmqaonc.supabase.co',
  })
  assert.ok(production.auth.includes('site_url = "https://pebble.garden"'))
  for (const domain of ['pebble.garden', 'mobile.pebble.garden']) assert.ok(production.auth.includes(`https://${domain}/auth/callback**`))
  assert.ok(!production.auth.includes('.dev.pebble.garden'))
  assert.ok(!production.auth.includes('com.cse416.meetpeople.dev://'))
})

test('frontend builds reject the wrong branch, project, missing key or unresolved commit', () => {
  const env = { DEPLOY_ENVIRONMENT: 'sandbox', VITE_BUILD_BRANCH: 'dev', VITE_BUILD_SHA: 'a'.repeat(40), VITE_SUPABASE_URL: 'https://wixdiotkntapwrbibaom.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'public-key', VITE_GOOGLE_MAPS_API_KEY: 'test-browser-key' }
  assert.deepEqual(validateFrontendConfiguration(env), { branch: 'dev', sha: env.VITE_BUILD_SHA, supabaseUrl: env.VITE_SUPABASE_URL })
  assert.throws(() => validateFrontendConfiguration({ ...env, VITE_BUILD_BRANCH: 'main' }), /dev/)
  assert.throws(() => validateFrontendConfiguration({ ...env, VITE_SUPABASE_URL: 'https://wacgxhsdhrqigrmqaonc.supabase.co' }), /matching Supabase/)
  assert.throws(() => validateFrontendConfiguration({ ...env, VITE_BUILD_SHA: 'dev' }), /commit SHA/)
  assert.throws(() => validateFrontendConfiguration({ ...env, VITE_SUPABASE_PUBLISHABLE_KEY: '' }), /public key/)
  for (const missing of [undefined, '', '   ']) {
    assert.throws(() => validateFrontendConfiguration({ ...env, VITE_GOOGLE_MAPS_API_KEY: missing }), /Maps browser key/)
  }
  assert.throws(() => validateFrontendConfiguration({ ...env, DEPLOY_ENVIRONMENT: 'other' }), /sandbox or production/)
  const production = { ...env, DEPLOY_ENVIRONMENT: 'production', VITE_BUILD_BRANCH: 'main', VITE_SUPABASE_URL: 'https://wacgxhsdhrqigrmqaonc.supabase.co' }
  assert.equal(validateFrontendConfiguration(production).branch, 'main')
  assert.throws(() => validateFrontendConfiguration({ ...production, VITE_GOOGLE_MAPS_API_KEY: '' }), /Maps browser key/)
  assert.throws(() => validateFrontendConfiguration({ ...production, VITE_BUILD_BRANCH: 'dev' }), /main/)
  assert.throws(() => validateFrontendConfiguration({ ...production, VITE_SUPABASE_URL: env.VITE_SUPABASE_URL }), /matching Supabase/)
})

test('dev web and mobile include their own screens and toolbar; production web excludes mobile and development controls', () => {
  const env = { ...process.env, DEPLOY_ENVIRONMENT: 'sandbox', VITE_BUILD_BRANCH: 'dev', VITE_BUILD_SHA: 'a'.repeat(40), VITE_SUPABASE_URL: 'https://wixdiotkntapwrbibaom.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'test-public-key', VITE_GOOGLE_MAPS_API_KEY: 'test-browser-maps-key', GOOGLE_MAPS_SERVER_API_KEY: 'private-server-key-must-not-be-bundled', SEARCH_LOCATION_SIGNING_KEY: 'private-signing-key-must-not-be-bundled' }
  const dist = mkdtempSync(join(tmpdir(), 'pebble-dist-'))
  const bundle = (product = 'web') => readdirSync(`${dist}/${product}/assets`).filter(file => file.endsWith('.js')).map(file => readFileSync(`${dist}/${product}/assets/${file}`, 'utf8')).join('\n')
  try {
    execFileSync('pnpm', ['build:web', '--outDir', `${dist}/web`, '--emptyOutDir'], { stdio: 'inherit', env: { ...env, VITE_DEV_TOOLS: 'true' } })
    assert.ok(bundle().includes('Development navigation'))
    assert.ok(!bundle().includes('/__dev/login'))
    assert.ok(!bundle().includes('auth-password'))
    execFileSync('pnpm', ['build:mobile', '--outDir', `${dist}/mobile`, '--emptyOutDir'], { stdio: 'inherit', env: { ...env, VITE_DEV_TOOLS: 'true' } })
    assert.ok(bundle('mobile').includes('Development navigation'))
    assert.ok(bundle('mobile').includes('auth-password'))
    assert.ok(!bundle('mobile').includes('/__dev/login'))
    assert.ok(bundle('mobile').includes(env.VITE_GOOGLE_MAPS_API_KEY), 'Public Maps key is compiled into mobile')
    execFileSync('node', ['scripts/configure-deployment.mjs', '--write-build-info'], { stdio: 'inherit', env: { ...env, PEBBLE_DIST: dist } })
    for (const product of ['web', 'mobile']) {
      assert.deepEqual(JSON.parse(readFileSync(`${dist}/${product}/build-info.json`, 'utf8')), { branch: 'dev', sha: env.VITE_BUILD_SHA, supabaseUrl: env.VITE_SUPABASE_URL, product })
      assert.ok(bundle(product).includes(env.VITE_SUPABASE_URL))
      assert.ok(!bundle(product).includes(env.GOOGLE_MAPS_SERVER_API_KEY))
      assert.ok(!bundle(product).includes(env.SEARCH_LOCATION_SIGNING_KEY))
      assert.ok(!readFileSync(`${dist}/${product}/build-info.json`, 'utf8').includes('Maps'))
    }
    execFileSync('pnpm', ['build:web', '--outDir', `${dist}/web`, '--emptyOutDir'], { stdio: 'inherit', env: { ...process.env, VITE_DEV_TOOLS: 'false' } })
    assert.ok(!bundle().includes('Development navigation'))
    assert.ok(!bundle().includes('/__dev/login'))
  } finally {
    rmSync(dist, { recursive: true, force: true })
  }
})

test('hosted smoke checks reject incorrect product, branch, commit, backend and frontend bundles', () => {
  const info = { branch: 'dev', sha: 'a'.repeat(40), supabaseUrl: 'https://wixdiotkntapwrbibaom.supabase.co', product: 'mobile' }
  function smoke(overrides = {}, javascript = `${info.supabaseUrl} auth-password test-browser-key`) {
    const mock = `globalThis.fetch = async input => {
      const path = new URL(input).pathname;
      const body = path === '/build-info.json' ? ${JSON.stringify({ ...info, ...overrides })}
        : path.startsWith('/assets/') ? ${JSON.stringify(javascript)}
        : path === '/api/health' ? {status:'ok'}
        : path === '/api/auth/email' ? {exists:false}
        : path === '/api/events' ? {events:[]}
        : path === '/api/matchmaking/account' ? {}
        : '<div id="root"></div><script src="/assets/index-test.js"></script>';
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
        status: path === '/api/matchmaking/account' ? 401 : 200,
        headers: {'content-type':'text/html', 'cache-control': path.startsWith('/assets/') ? 'immutable' : 'private, no-store'}
      });
    };`
    return execFileSync('node', ['--import', `data:text/javascript,${encodeURIComponent(mock)}`, 'tests/integration/hosted/test-hosted.mjs', 'https://example.test'], {
      env: { ...process.env, HOSTED_PRODUCT: 'mobile', VITE_BUILD_BRANCH: info.branch, RELEASE_SHA: info.sha, VITE_SUPABASE_URL: info.supabaseUrl, VITE_GOOGLE_MAPS_API_KEY: 'test-browser-key' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  }
  assert.doesNotThrow(() => smoke())
  for (const overrides of [{product:'web'}, {branch:'main'}, {sha:'b'.repeat(40)}, {supabaseUrl:'https://wacgxhsdhrqigrmqaonc.supabase.co'}]) {
    assert.throws(() => smoke(overrides))
  }
  assert.throws(() => smoke({}, 'https://wacgxhsdhrqigrmqaonc.supabase.co auth-password'))
  assert.throws(() => smoke({}, info.supabaseUrl))
  assert.throws(() => smoke({}, `${info.supabaseUrl} auth-password`), /Command failed/, 'Missing Maps key must fail the mobile hosted smoke')
})

test('both environments deploy the API identically, each with only its own resources', () => {
  const directory = mkdtempSync(join(tmpdir(), 'pebble-maps-deploy-'))
  try {
    // The script can invoke only this mock gcloud; no network or credentials are used.
    const mock = join(directory, 'gcloud')
    writeFileSync(mock, '#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2)))\n')
    chmodSync(mock, 0o755)
    const base = {
      ...process.env, PATH: `${directory}:${process.env.PATH}`,
      DEPLOY_ENVIRONMENT: 'sandbox', GCP_PROJECT_ID: 'cse416-meet-people', GCP_REGION: 'us-east4',
      API_SERVICE: 'pebble-api-sandbox', API_SECRET: 'pebble-supabase-service-role-sandbox',
      API_RUNTIME_ACCOUNT: 'pebble-api-sandbox@cse416-meet-people.iam.gserviceaccount.com',
      API_IMAGE: `example.test/api@sha256:${'a'.repeat(64)}`,
      SUPABASE_URL: 'https://wixdiotkntapwrbibaom.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'public-key',
    }
    const deploy = env => JSON.parse(execFileSync('sh', ['scripts/deploy-api.sh'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
    const args = deploy(base)
    assert.deepEqual(args.slice(0, 3), ['run', 'deploy', 'pebble-api-sandbox'])
    assert.ok(args.includes('--network=pebble-sandbox-egress'))
    assert.ok(args.includes('--subnet=pebble-sandbox-egress-us-east4'))
    assert.ok(args.includes('--vpc-egress=all-traffic'))
    const vars = args.find(arg => arg.startsWith('--update-env-vars='))
    assert.ok(vars.includes('GOOGLE_MAPS_STORAGE_APPROVED=true'))
    assert.ok(vars.includes('GOOGLE_MAPS_REQUESTS_PER_DAY=200'))
    assert.ok(vars.includes('GOOGLE_MAPS_OAUTH_PROJECT=cse416-meet-people'))
    assert.ok(vars.includes(`SUPABASE_URL=${base.SUPABASE_URL}`))
    assert.ok(args.includes('--update-secrets=SUPABASE_SERVICE_ROLE_KEY=pebble-supabase-service-role-sandbox:latest,GOOGLE_MAPS_SERVER_API_KEY=pebble-google-maps-server-key-sandbox:1,SEARCH_LOCATION_SIGNING_KEY=pebble-search-location-signing-key-sandbox:1'))
    assert.ok(!args.some(arg => arg.startsWith('--set-env-vars=') || arg.startsWith('--set-secrets=')))
    assert.ok(!args.join(' ').includes('VITE_GOOGLE_MAPS_API_KEY'))
    const production = deploy({ ...base, DEPLOY_ENVIRONMENT: 'production', API_SERVICE: 'pebble-api', API_SECRET: 'pebble-supabase-service-role', API_RUNTIME_ACCOUNT: 'pebble-api@cse416-meet-people.iam.gserviceaccount.com', SUPABASE_URL: 'https://wacgxhsdhrqigrmqaonc.supabase.co' })
    assert.ok(production.includes('--update-secrets=SUPABASE_SERVICE_ROLE_KEY=pebble-supabase-service-role:latest,GOOGLE_MAPS_SERVER_API_KEY=pebble-google-maps-server-key-production:1,SEARCH_LOCATION_SIGNING_KEY=pebble-search-location-signing-key-production:1'))
    assert.ok(production.some(arg => arg.startsWith('--update-env-vars=')))
    assert.ok(!production.some(arg => arg.startsWith('--set-env-vars=') || arg.startsWith('--set-secrets=')), 'Production must not replace unrelated runtime configuration')
    assert.ok(!production.join(' ').includes('sandbox'))
    assert.ok(production.includes('--network=pebble-production-egress'))
    assert.ok(production.includes('--subnet=pebble-production-egress-us-east4'))
    assert.ok(production.includes('--vpc-egress=all-traffic'))
    const normalize = argv => argv.join('\n').replace(/-?(sandbox|production)/g, '').replaceAll(base.SUPABASE_URL, 'DATABASE').replaceAll('https://wacgxhsdhrqigrmqaonc.supabase.co', 'DATABASE')
    assert.equal(normalize(args), normalize(production), 'Only resource names may differ between environments')
    for (const overrides of [
      { API_SERVICE: 'pebble-api' }, { API_SECRET: 'pebble-supabase-service-role' },
      { API_RUNTIME_ACCOUNT: 'pebble-api@cse416-meet-people.iam.gserviceaccount.com' },
      { SUPABASE_URL: 'https://wacgxhsdhrqigrmqaonc.supabase.co' },
      { GCP_PROJECT_ID: 'other-project' }, { GCP_REGION: 'us-east1' },
      { DEPLOY_ENVIRONMENT: 'typo' }, { DEPLOY_ENVIRONMENT: 'production' }, { DEPLOY_ENVIRONMENT: '' },
    ]) assert.throws(() => deploy({ ...base, ...overrides }))
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('release preparation and smoke receive only environment-scoped public Maps keys from GitHub variables', () => {
  const prepare = readFileSync('.github/workflows/prepare.yml', 'utf8')
  const release = readFileSync('.github/workflows/release.yml', 'utf8')
  assert.ok(prepare.includes('VITE_GOOGLE_MAPS_API_KEY: ${{ vars.VITE_GOOGLE_MAPS_API_KEY }}'))
  assert.ok(release.includes('VITE_GOOGLE_MAPS_API_KEY: ${{ vars.VITE_GOOGLE_MAPS_API_KEY }}'))
  for (const workflow of [prepare, release]) {
    assert.ok(!workflow.includes('secrets.GOOGLE_MAPS_SERVER_API_KEY'))
    assert.ok(!workflow.includes('secrets.SEARCH_LOCATION_SIGNING_KEY'))
  }
})

test('Android CI installs explicit current SDK packages instead of obsolete action defaults', () => {
  const workflow = readFileSync('.github/workflows/android-checks.yml', 'utf8')
  const setup = workflow.match(/uses: android-actions\/setup-android@v4\s+with:([\s\S]*?)(?=\n {6}-)/)?.[1]
  assert.ok(setup, 'Android setup must override the action package defaults')
  assert.ok(setup.includes("packages: 'platform-tools platforms;android-36 build-tools;36.0.0'"))
  assert.ok(setup.includes("log-accepted-android-sdk-licenses: 'false'"))
  assert.ok(workflow.includes('assembleProductionDebug assembleSandboxDebug'), 'Both flavours must compile')
})

test('pending Android push migrations follow the existing hosted migration head in dependency order', () => {
  // Sandbox's failed dry-run confirmed these two migrations had never been applied.
  // Fresh-database replay alone cannot catch an older pending file on a hosted DB.
  const hostedHead = '20261101000000'
  const names = readdirSync('supabase/migrations').filter(name => name.endsWith('.sql')).sort()
  const pending = names.filter(name => /_push_(notifications|accepted_and_match)\.sql$/.test(name))
  assert.deepEqual(pending, [
    '20261104060000_push_notifications.sql',
    '20261104060100_push_accepted_and_match.sql',
  ])
  assert.ok(pending.every(name => name.slice(0, 14) > hostedHead), 'Pending push migrations must not predate the deployed ledger')
  assert.ok(readFileSync(`supabase/migrations/${pending[0]}`, 'utf8').includes('create table if not exists public.push_outbox'))
  assert.ok(readFileSync(`supabase/migrations/${pending[1]}`, 'utf8').includes('alter table public.push_outbox'))
  const release = readFileSync('.github/workflows/release.yml', 'utf8')
  assert.ok(release.includes('node scripts/push-reviewed-migrations.mjs --dry-run'))
  assert.ok(stageSteps('backend', stageEnv).some(([, , args]) => args.join(' ') === 'scripts/push-reviewed-migrations.mjs --yes'))
  assert.ok(!release.includes('--include-all') && !readFileSync('scripts/deploy-stages.mjs', 'utf8').includes('--include-all'), 'Do not bypass migration-order review for all future releases')
})
