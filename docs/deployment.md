# Deployment and hosting

This is the setup, release and recovery runbook. Workflow behavior lives in
`.github/workflows/{checks,ci,prepare,release}.yml`; generated Hosting/Auth settings come
from `scripts/configure-deployment.mjs`. For local setup, use
[development onboarding](development-onboarding.md); for test commands, use
[tests/README.md](../tests/README.md).

## Environments

| URL | Firebase site | Product / artifact | Branch | Supabase | Developer toolbar |
| --- | --- | --- | --- | --- | --- |
| https://pebble.garden | `cse416-meet-people` | Web / `dist/web` | `main` | `pebble-production` | Off |
| https://mobile.pebble.garden | `cse416-meet-people-mobile` | Mobile / `dist/mobile` | `main` | `pebble-production` | Off |
| https://web.dev.pebble.garden | `cse416-meet-people-sandbox` | Web / `dist/web` | `dev` | `pebble-sandbox` | On |
| https://mobile.dev.pebble.garden | `cse416-meet-people-dev` | Mobile / `dist/mobile` | `dev` | `pebble-sandbox` | On |

Each site's `https://<site>.web.app` URL serves the same product as its custom domain.
Web stays responsive on desktop and phone browsers. Mobile is the authenticated
application and the source for Capacitor Android and future iOS builds.
Both products in an environment share its data; sessions/localStorage remain separate per origin.

| Environment | Supabase project | Reference | Region |
| --- | --- | --- | --- |
| Production | `pebble-production` | `wacgxhsdhrqigrmqaonc` | `ca-central-1` |
| Sandbox | `pebble-sandbox` | `wixdiotkntapwrbibaom` | `us-east-1` |

Both Supabase projects belong to the school-owned `pebble` organization.
GCP/Firebase resources share project `cse416-meet-people` (`368545465466`), with
Cloud Run in `us-east4`. Sandbox has separate services, runtime/deployer identities,
registry repository, secret and OIDC pool. This is resource/data separation within
one GCP project, not a separate IAM or billing boundary.

Firebase serves static assets and rewrites `/api/**` to Cloud Run before the SPA
fallback. `pinTag` binds each Hosting release to its API revision. API responses
use `private, no-store`; hashed assets use immutable caching. Protected API routes
verify bearer tokens. The Cloud Run service permits public invocation for Hosting.
API containers scale to zero, with a maximum of two instances per service.

## Releases

Pushes to **main deploy production** and pushes to **dev deploy sandbox**, through
the same workflow and stages. Both can also be run manually (see below). The
environments use separate GitHub settings and backends. Both
sandbox builds use one resolved commit, one API deployment and one database.

1. Open a PR into `dev`. GitHub runs full CI and Android compilation. Merging it
   deploys sandbox, so every change is exercised there before production.
2. Open a PR from `dev` into `main`. `Main source` (required check `Require dev`)
   rejects PRs into `main` from any other branch or fork, so hotfixes go through
   `dev` first. Full CI also verifies the proposed production merge and supplies
   the required `Checks / CI` result on the PR. Use a merge commit to preserve ancestry.
3. Merging into `main` runs `Deploy`, which resolves one commit SHA and prepares
   production frontend and API image builds without re-running tests.
4. Deployment downloads frontend artifacts from the same workflow run and uses the
   prepared API image by digest. It does not rebuild them. It then runs five stages:

   | Stage | Where | What |
   |---|---|---|
   | Preflight | `release.yml` | settings validation, image check, production recovery policy, migration preview. Changes nothing. |
   | Backend | `deploy-stages.mjs backend` | Edge Functions, reviewed migrations (no development seeds), product schema, hosted config, event sync |
   | Services | `deploy-stages.mjs services` | API, push and event-group workers with their schedules; keeps the Supabase dining cron paused |
   | Hosting | `release.yml` | web site, then mobile site |
   | Verify | `release.yml` | hosted smoke checks and summary |

5. Every deployed URL runs hosted smoke checks, even if another URL fails. Any
   failed smoke check fails the run; it does not automatically roll back changes.

**Adding to a release:** add Edge Functions to `EDGE_FUNCTIONS` and new backend
or service steps to `scripts/deploy-stages.mjs`, not to `release.yml`. A test
fails if a directory in `supabase/functions/` is in neither `EDGE_FUNCTIONS` nor
`UNDEPLOYED_FUNCTIONS` (currently `ingest-ticketmaster`, deliberately not deployed).

**After a partial failure:** every step is safe to repeat (function and Cloud Run
deploys overwrite, applied migrations are skipped, schedules are reconciled), so
fix the cause and re-run Deploy. Each step's log is a collapsible group, and the
failing step is reported as an error naming it. To roll production back, use a
manual production redeploy of the previous main SHA. Migrations are never reverted.

Version tags are release labels only. Production pipelines queue as complete runs
(`queue: max`, up to 100 pending), preventing faster builds from overtaking an
already-running release. GitHub queues by arrival at the concurrency group, not
strict commit chronology. Active releases are never automatically cancelled.
Production and sandbox have independent deployment locks, covering mutations and
smoke checks. Sandbox builds run concurrently; only the deployment job is serialized,
and GitHub may replace a pending sandbox deployment with a newer one.
Hosting sites publish sequentially because each site's `pinTag` updates the shared
API service. Concurrent site publishing can cause Cloud Run resource-version conflicts.

CI runs three independent lanes:

- Static/unit/container: typecheck once, lint, unit tests and a Docker validation build.
- Source browser: isolated source-mocked Playwright journeys, without a database dependency.
- Integration: disposable database reset/generated types, SQL security, local integration,
  deployment controls, optimized dev web/mobile and production web builds, and built-browser tests.

Deployment checks leave the verified production-mode web frontend for the built-browser tests;
the API compiles once outside Docker. Release preparation writes the Docker layer
cache (`scope=api`) from `main`/`dev`, where PR CI can read it; caches written by PR
CI are invisible to releases. Production/sandbox frontend builds remain separate
from local-test bundles because they embed different backend settings. Browser
lanes use 4 Playwright workers (the 4 vCPUs of a public-repo runner).
The aggregate `Checks / CI` required check on `dev` succeeds only if all three lanes pass.
CI never resets a hosted database. Schema replay checks event filtering, pagination,
details and service-role permissions on fresh and legacy databases. Built-browser
checks also call the real events endpoint, so a missing RPC fails before deployment.

The events HTTP 503 in release run `41255109334` came from a missing
`public.public_live_events` RPC. Migration `20261031000000_public_live_events.sql`
adds the shared list/detail function without changing stored event data. It was
applied to sandbox and production on 2026-10-31 and recorded in both migration
histories. Full hosted smoke checks passed on all three custom domains and all
three Firebase `web.app` sites; real event list/detail requests returned HTTP 200.

Before parallelization, full CI took 5m 21s on release run `41255109334` and
8m 14s on PR run `41255092586`. The release then spent roughly 2m 30s–3m deploying
before failing its hosted events check. Use these as the baseline; measure the
first successful runs of the parallel pipeline before claiming a speedup.

### Manual sandbox deployment

Merging into dev deploys sandbox automatically. To redeploy or roll sandbox back,
use Actions → **Deploy** → **Run workflow**, with workflow branch **dev** or **main**:

- Environment: `sandbox`
- Source ref: `dev` (or blank), or a full commit SHA already on dev

```sh
gh workflow run release.yml --ref dev \
  -f environment=sandbox -f source_ref=dev
```

The source is resolved once and deployed at that SHA without re-running tests; it
already passed its PR into dev. Commits outside dev are rejected. Both sandbox
sites are replaced. Production changes only on main releases.

### Manual production redeploy

To redeploy (or roll back to) a commit already on main, supply its full 40-character SHA:

```sh
gh workflow run release.yml --ref main \
  -f environment=production -f source_ref=FULL_MAIN_COMMIT_SHA
```

Every release validates resource isolation, builds, applies migrations and runs
hosted smoke checks. The summary records actor, SHA, image, URLs and result. Repository write access permits workflow
dispatch; admin merge bypass is a separate permission. Neither GitHub environment
adds an approval prompt. OIDC uses the deployment workflow on the permitted branch, without
downloaded service-account keys.

## Configuration

Use Node 22, the declared pnpm version and the tools provided by `nix develop`.
Configure variables and secrets separately in GitHub's `production` and `sandbox`
environments:

| Location | Values |
| --- | --- |
| GitHub environment variables | `GCP_PROJECT_ID`, `GCP_REGION`, `GAR_REPOSITORY`, `GCP_DEPLOY_SA_EMAIL`, `GCP_WIF_PROVIDER`, `API_SERVICE`, `API_RUNTIME_ACCOUNT`, `API_SECRET`, `WORKER_JOB`, `WORKER_RUNTIME_ACCOUNT`, `FIREBASE_WEB_SITE_ID`, `FIREBASE_MOBILE_SITE_ID`, `SUPABASE_PROJECT_REF`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` |
| GitHub environment secret | `SUPABASE_ACCESS_TOKEN`, with access to that environment's Supabase project |
| GCP Secret Manager | `pebble-supabase-service-role` / `pebble-supabase-service-role-sandbox`, accessible to the matching API runtime identity |
| Supabase Vault | `pebble_project_url`, `pebble_ingest_token`, `pebble_embed_secret` |
| Supabase Edge secrets | `INGEST_TOKEN`, `EMBED_SHARED_SECRET`, optional `GEMINI_API_KEY` and `TICKETMASTER_API_KEY` |

The sandbox OIDC provider permits only `release.yml` on `dev` or `main`, bound to
the matching workflow ref, repository ID and sandbox environment. Main remains
allowed for manual sandbox releases; the resolver still requires source ancestry
on dev. Production OIDC remains main-only. After changing these policies, update
the existing provider with the condition from `scripts/bootstrap-gcp.sh`; a full
bootstrap is unnecessary for an existing environment. The existing sandbox
provider was updated and read back successfully on 2026-10-31.

`VITE_*` values are public and compiled into the frontend; never put private keys
there. Changing them requires a rebuild. Sandbox must use its own Supabase ref/key:
deployment validation rejects production database/site/secret targets.
The frontend builds use explicit `VITE_DEV_TOOLS=false` / `true` and show
branch/short SHA in the developer toolbar. Local-login helpers remain absent.
Preparation rejects a mismatched branch or Supabase URL before building. Release
artifacts include `build-info.json` with product, branch, commit and Supabase URL.
Hosted smoke checks compare it with the intended release and verify the actual
JavaScript's Supabase URL and web/mobile entry point.

### Environment parity

Sandbox and production run the same scripts with the same settings. Only resource
names, the database, domains and secret values differ (`-sandbox` suffix, or the
environment name in secret names). Deliberate exceptions:

- Sandbox builds with the developer toolbar (and its Garden demo-funds shortcut).
- Only production runs the backup-policy check before deploying.

The Supabase project refs live only in `supabaseRefs` in
`scripts/configure-deployment.mjs`; other scripts import them. The exception is
the SB Engaged Edge Function's unused mirror mode, which hard-codes the production
export URL.

### Maps deployment

Configure **GitHub environment → Variables → `VITE_GOOGLE_MAPS_API_KEY`** with that
environment's public, website-restricted browser key. `prepare.yml` passes it to
the frontend build, which fails if it is missing. Private Maps/signing values stay
in Secret Manager and must never become `VITE_*` variables or build secrets.

`scripts/deploy-api.sh` declares, for each environment:

| Runtime setting | Value |
| --- | --- |
| `GOOGLE_MAPS_OAUTH_PROJECT` | The GCP project; Places/Geocoding use the runtime identity (ADC), not the server key |
| `GOOGLE_MAPS_SERVER_API_KEY` | Secret Manager `pebble-google-maps-server-key-<environment>`, version `1` (unused while OAuth is set) |
| `SEARCH_LOCATION_SIGNING_KEY` | Secret Manager `pebble-search-location-signing-key-<environment>`, version `1` |
| `GOOGLE_MAPS_STORAGE_APPROVED` | `true` |
| `GOOGLE_MAPS_REQUESTS_PER_DAY` | `200` per API process, not an account-wide spending cap |
| Direct VPC network / subnet | `pebble-<environment>-egress` / `pebble-<environment>-egress-us-east4`, `all-traffic` |

The API runtime identity needs `roles/serviceusage.serviceUsageConsumer` (otherwise
Google returns `USER_PROJECT_DENIED`) and Secret Accessor on both secrets;
`scripts/bootstrap-gcp.sh` grants these. Each database's
`location_private.map_signing_key` must hold the same bytes as its signing secret,
and the owner-only purge must run at least every 15 minutes. See
[Google search locations](google-search-locations.md).

Both use `--update-env-vars`/`--update-secrets`, so unrelated runtime settings are
kept. Secret versions are pinned: rotation requires updating the references and,
for the signing secret, coordinating the database value.

Emergency disable: set `GOOGLE_MAPS_STORAGE_APPROVED=false` on Cloud Run and route
Hosting to that revision; **pause releases or change `deploy-api.sh` too**,
otherwise the next release restores `true`.

Site variables are `FIREBASE_WEB_SITE_ID=cse416-meet-people` and
`FIREBASE_MOBILE_SITE_ID=cse416-meet-people-mobile` in production;
`FIREBASE_WEB_SITE_ID=cse416-meet-people-sandbox` and
`FIREBASE_MOBILE_SITE_ID=cse416-meet-people-dev` in sandbox. The sandbox variables
were configured in GitHub on 2026-11-01. Before the first production release with
the mobile site, create the `cse416-meet-people-mobile` Hosting site, connect
`mobile.pebble.garden`, set the production `FIREBASE_MOBILE_SITE_ID` variable, and
allow the new origins in the production Maps browser key's website restrictions. Legacy Hosting/Devtools variables remain for
older workflow revisions; the new workflow uses the explicit product names.

The workflow uses `supabase link` and CLI-managed database credentials through the
discovered pooler. The old `SUPABASE_DB_URL` secret is not consumed.

`scripts/configure-deployment.mjs` creates ignored
`hosting/deployment/supabase/config.toml`. The generated Auth configuration enables
signup with email confirmation and secure password changes. It allows callback
and reset routes on the environment's custom domains and `web.app` origins, plus
the existing `com.cse416.meetpeople://app/` native callback/reset routes. Sandbox
also allows the `com.cse416.meetpeople.dev://app/` routes used by the side-by-side
Pebble Dev APK (the Android `sandbox` flavour). The default Auth URL is each
environment's web origin: `https://web.dev.pebble.garden` in sandbox and
`https://pebble.garden` in production. Mobile clients request their
explicit callback destination.
Do not push local development `supabase/config.toml` to hosted projects.

### Recreate infrastructure

```sh
gcloud auth login
export GCP_PROJECT_ID=cse416-meet-people
export GITHUB_REPOSITORY=sadneo/meet-people
export GITHUB_REPOSITORY_ID=1361380520
sh scripts/bootstrap-gcp.sh
```

Repeat with `DEPLOY_ENVIRONMENT=sandbox` for sandbox resources. Bootstrap creates
missing infrastructure, IAM and environment-scoped GitHub variables. It does not
create billing accounts, Hosting sites, Supabase projects or SMTP services.
Populate each runtime secret from stdin before deploying its API.

After migrations and Edge deployment, the Release workflow runs `pnpm hosting:configure`,
which preserves generated shared tokens, synchronizes Vault/Edge secrets and pushes
hosted Auth settings. It runs only in CI and refuses to run locally. It uses
`SUPABASE_PROJECT_REF` for the intended environment and `HOSTED_CONFIG_WORKDIR`
set to `hosting/deployment`, which `node scripts/configure-deployment.mjs` generates
for that environment. There is no fallback, so one environment's Auth settings can
never be pushed to the other. Optional provider secrets come from the workflow
environment; unsupplied Edge secrets are preserved. To change one hosted function
secret by hand, run `pnpm exec supabase secrets set --project-ref <ref> NAME=value`.

### Database sources

`supabase/migrations/` is applied history. Active product SQL inputs live in
[`supabase/schema-sources/`](../supabase/schema-sources/README.md), including the
legacy/native-UUID adapters. `scripts/generate-product-migrations.mjs` produces
the prerequisite and UUID projection snapshots. Tests verify their source hashes.
Fresh databases install native UUID prerequisites before matching migrations;
activated databases retain their messaging schema and are checked for required RPCs.
Use forward migrations for installed databases, rather than rewriting history.

## Provider and owner setup

- **Deployment access:** create/renew a Supabase personal access token in
  [account tokens](https://supabase.com/dashboard/account/tokens) and save it as
  `SUPABASE_ACCESS_TOKEN` in each GitHub environment. Do not substitute a public
  key, service-role key or database password.
- **Email:** configure a verified transactional SMTP sender in each Supabase
  project's Authentication email settings. Disable link tracking for Auth emails.
  Keep email confirmation enabled. Verify invitation/reset delivery to an external
  inbox and complete a password reset; a dashboard's "sent" status is insufficient.
- **Google login:** configure the provider client ID/secret in hosted Supabase,
  independently of local CLI settings. Authorize the environment's web origins and
  `https://<project-ref>.supabase.co/auth/v1/callback` in Google Cloud. This is not
  the app's `/auth/callback` URL. Add permitted Google test users if the consent app
  is in Testing. See [accounts](accounts.md) for application session behavior.
- **Embeddings:** set server-only `GEMINI_API_KEY` in Supabase Edge secrets, then
  verify an authenticated `embed-interest` response with 3,072 dimensions. Saving
  the key does not backfill existing null embeddings or enable group workers.
- **Ingestion:** deploy `ingest-ticketmaster` only after supplying its key. For
  SB Engaged, inspect final `ingestion_runs` results, not just cron enqueue success.
  `select hosting_private.ingest_sbengaged();` requests an import;
  `select cron.unschedule('pebble-ingest-sbengaged');` stops scheduling. The schedule
  definition lives in `20261016130000_hosted_services.sql`.
- **Billing and alerts:** confirm the linked Google billing account's credit
  balance/expiry and recipients for the project-filtered $25 budget. Budgets are
  alerts, not spending caps. Google credits do not pay Supabase charges. Choose and
  verify a Cloud Monitoring notification channel for `pebble-api-health`; an uptime
  probe alone does not send incident emails.

## Custom domains

Attach `pebble.garden` to `cse416-meet-people`, `web.dev.pebble.garden` to
`cse416-meet-people-sandbox`, and `mobile.dev.pebble.garden` to
`cse416-meet-people-dev`, as serving domains rather than redirects. Keep Porkbun's
nameservers and copy Firebase's exact required records:

| Type | Porkbun Host (relative to `pebble.garden`) | Value |
| --- | --- | --- |
| A | Leave blank | `199.36.158.100` |
| TXT | Leave blank | `hosting-site=cse416-meet-people` |
| CNAME | `web.dev` | `cse416-meet-people-sandbox.web.app` |
| CNAME | `mobile.dev` | `cse416-meet-people-dev.web.app` |

Add any `_acme-challenge` TXT records supplied by Firebase's current verification
requirements; tokens can rotate, so read them from Firebase rather than old docs.
Remove conflicting parking records only at affected hosts. Keep ownership records
for certificate renewal. Domain mappings are persistent cloud configuration;
frontend deployment does not create them.

After HTTPS is active, apply generated Auth settings and verify enabled OAuth
origins. Production's Site URL is `https://pebble.garden`; sandbox's is
`https://mobile.dev.pebble.garden`. Each mobile client requests authentication links for its own
origin. Run `pnpm test:hosted URL` for each domain before updating the uptime probe.

Last verified **2026-10-31**, after the events RPC migration: all three custom
domains and all three Firebase `web.app` sites passed hosted smoke checks.
Earlier web dev DNS/HTTPS and events HTTP 503 blockers are resolved. These checks
do not establish interactive Google sign-in or email delivery.

On 2026-11-01, the dev-web domain connection was created on the sandbox site and
its old developer-site connection removed after sandbox ownership became active.
All three domain connections report active host, ownership and certificate states.
Cached dev-web “Site Not Found” responses cleared after cloning and releasing the
existing sandbox version: release `1793555205800000`, version `ab6a70028da4c739`,
with the original API tag `fh-05af2c491dd8059c` preserved. Hosted smoke checks passed
on all three custom domains after the move. These checks cover the existing
deployed applications; product separation and the updated Auth defaults become
live when the updated workflows/code are released from their respective branches.

### Firebase "Site Not Found" with an active domain

Check the bare homepage, `/index.html`, a fresh query URL, and `/api/health`.
If only the bare homepage returns a cache-hit 404, distinguish stale CDN content
from a missing deployment before changing DNS or app code. On 2026-10-31, cloning
and releasing the identical active production version cleared this condition
(release `1793490303177000`, version `c5da70460d8e1b5d`). Compare file hashes and
serving configuration first, preserving the API revision pin. Firebase rejects
releasing the already-active version directly, so a new clone is required.

## Recovery and verification

- Redeploy a previously deployed SHA on the destination branch (`main` for
  production, `dev` for sandbox), or restore a prior Hosting release.
  Its pinned rewrite follows the paired API revision, not default Cloud Run traffic.
- If the direct Cloud Run URL also needs rollback, move its traffic to the prior
  revision. Retain image digests and tagged revisions needed by Hosting releases.
- Code rollback does not undo migrations or stored data. Use additive forward fixes;
  failed smoke checks do not automatically roll back a deployment.
- Use Cloud Run and Supabase logs without logging tokens, request bodies, Vault
  values or provider keys.
- `scripts/deploy-workers.mjs` deploys the push dispatcher (every minute) and the
  event-group worker (every 2 minutes) as Cloud Run Jobs with Cloud Scheduler, in
  both environments. Jobs have zero retries; uncertain scoring must not be
  automatically repeated. The worker signs in with
  `pebble-event-group-worker-credentials-<environment>`, an internal Auth identity
  enabled in `event_group_private.workers`.

```sh
pnpm test
pnpm test:hosted https://pebble.garden
pnpm test:hosted https://web.dev.pebble.garden
pnpm test:hosted https://mobile.dev.pebble.garden
```

The smoke check covers SPA routes/assets, API health, database-backed reads and
anonymous private-account denial. Hosted account/product checks additionally
create disposable users and require `--target sandbox|production` plus that
target's `*_SUPABASE_SERVICE_ROLE_KEY` in `.env`; see
[test prerequisites](../tests/README.md#integration-tests).
