# infra

OpenTofu for the one cloud project Pebble keeps: a Firebase project used only for push
notifications (FCM), owned by the team account `dev.pebble.garden@gmail.com`, with no billing
account. A person makes the project in the console. OpenTofu then adds what goes inside it: the APIs
push needs, the two Android apps (`garden.pebble.android` and `garden.pebble.android.dev`) and a
service account that may only send FCM messages, whose key the API reads from
`FCM_SERVICE_ACCOUNT_JSON`.

## Google sign-in for this repo

`.envrc` gives the repo its own gcloud configuration in `.gcloud/` (ignored by git), so signing in
here does not touch `~/.config/gcloud` or the accounts you use elsewhere. It also points OpenTofu at
`.gcloud/application_default_credentials.json`, so OpenTofu never falls back to your global login.
After pulling a change to `.envrc`, run `direnv allow` once.

Check which account you are using:

    gcloud auth list                                  # this repo's gcloud only
    curl -s "https://oauth2.googleapis.com/tokeninfo?access_token=$(gcloud auth application-default print-access-token)" | grep email

The second line prints the account OpenTofu acts as. It must be `dev.pebble.garden@gmail.com`.
`gcloud auth application-default login` may warn that `GOOGLE_APPLICATION_CREDENTIALS` is set. That
is expected: the variable points at the file the login writes.

## Making the project (by hand)

1. In a browser profile signed in as `dev.pebble.garden@gmail.com`, open
   https://console.firebase.google.com and choose **Create a project**.
2. Name it `Pebble`. Under the name, the console proposes a **project id**: it is globally unique,
   permanent, and goes in every config, so click it to edit it if you want a cleaner one (for
   example `pebble-garden`). Write it down.
3. Leave **Gemini in Firebase** and **Google Analytics** off. Create the project. Do not upgrade the
   plan: it stays on Spark, the free plan, with no billing account.
4. Do not add any apps in the console. OpenTofu adds them.
5. If you lose the id later: Firebase console, gear icon, **Project settings**, **General**,
   **Project ID**. Or run `gcloud projects list` once you are signed in.

## Signing in and applying

From the repo root, in the dev shell:

    gcloud auth login dev.pebble.garden@gmail.com       # for gcloud itself
    gcloud auth application-default login               # for OpenTofu; pick the same account
    gcloud config set project <project id>

Then write the id to `infra/terraform.tfvars` and commit it: `project_id = "<project id>"`.

Google puts a new account's projects under an organization it makes for that account
(`dev-pebble-garden-org`, id `1056788130462`), which blocks service-account keys by default.
`main.tf` exempts this project alone, which needs this role, granted once:

    gcloud organizations add-iam-policy-binding 1056788130462 \
      --member=user:dev.pebble.garden@gmail.com --role=roles/orgpolicy.policyAdmin --condition=None

The exemption takes a minute or two to reach Google's servers. If the first apply fails on the key
with "Key creation is not allowed", run `tofu apply` again.

    cd infra
    tofu init
    tofu plan          # 11 resources to add, nothing to change or destroy
    tofu apply
    tofu output -raw google_services_json > ../frontend/android/app/google-services.json
    tofu output -raw fcm_service_account_json          # FCM_SERVICE_ACCOUNT_JSON, in single quotes

The `google-services.json` file ships inside the app; its API keys are not secrets. The service
account key is a secret and goes only into each node's `.env` (docs/DEPLOY.md).

## Checks after applying

- Firebase console, **Project settings**, **General**: two Android apps, with the right package names.
- `gcloud services list --enabled | grep fcm` lists `fcm.googleapis.com` and
  `fcmregistrations.googleapis.com`.
- The generated `google-services.json` has the new project id and two clients.
- The API starts with the new `FCM_SERVICE_ACCOUNT_JSON`, and a notification sent from it reaches an
  Android phone running a build made with the new `google-services.json`.

## State

`terraform.tfstate` stays on the machine that applied, ignored by git. It contains the service
account's private key, so keep it like any other secret and back it up with the deploy secrets.
Without it, the next apply cannot see what exists. To rotate the key, run
`tofu apply -replace=google_service_account_key.fcm_sender`, then update `FCM_SERVICE_ACCOUNT_JSON`.

## What OpenTofu does not do

- **Making or deleting the project.** That happens in the console, as above. `tofu destroy` removes
  the apps, the service account and its key, and never the project. An app's package name cannot be
  registered again after its app is deleted.
- **Google sign-in's OAuth client (PEB-36).** Google has no API for ordinary OAuth clients or the
  consent screen. The API's current web client (`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`) lives
  in the old `cse416-meet-people` project and goes away with it, so make a new one in this project
  before deleting the old one: Google Cloud console, **Google Auth Platform**, then **Branding**
  (app name, support email, the public site's domain), **Audience** (External, then Publish app),
  **Clients**, **Create client**, **Web application**, with the redirect URI
  `<APP_URL>/api/auth/callback/google` (one per environment, including local dev's `http://127.0.0.1:3002/api/auth/callback/google`
  from `.env.example`). The Android app needs no client of its own (docs/ANDROID-RELEASE.md). Users who signed
  in with Google keep their accounts: Google gives a person the same subject id under every client.
- **Deleting the old projects.** They were made by hand and are deleted by hand
  (docs/REBUILD.md, step 8).
