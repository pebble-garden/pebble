# The one cloud project Pebble keeps: Firebase, used only for push notifications (FCM). No billing
# account is attached; FCM is free on Firebase's no-cost plan. Everything else runs on our own
# machines (docs/DEPLOY.md).
#
# The project itself is made by hand in the Firebase console, owned by the team's Google account
# (README.md). OpenTofu manages what is inside it, with that account's application default
# credentials.

# Firebase's APIs refuse user credentials unless a quota project is named: the project itself.
provider "google-beta" {
  user_project_override = true
  billing_project       = var.project_id
}

# Fails the plan if the id is wrong or the signed-in account cannot see the project. If Firebase
# was not added to it, creating the apps fails instead.
data "google_project" "pebble" {
  provider   = google-beta
  project_id = var.project_id
}

resource "google_project_service" "apis" {
  provider = google-beta
  project  = data.google_project.pebble.project_id
  for_each = toset([
    "iam.googleapis.com",
    # Setting the project's exemption from the organization's key block (below).
    "orgpolicy.googleapis.com",
    # The key each Android app is given, which the app sends to register for push.
    "apikeys.googleapis.com",
    # Sending (the API's FCM HTTP v1 calls) and device registration (the app).
    "fcm.googleapis.com",
    "fcmregistrations.googleapis.com",
  ])
  service = each.value

  # The console may have turned these on already; leave them on if this file stops managing them.
  disable_on_destroy = false
}

resource "google_firebase_android_app" "app" {
  provider = google-beta
  for_each = {
    release = var.android_package
    dev     = "${var.android_package}.dev"
  }
  project      = data.google_project.pebble.project_id
  display_name = each.key == "release" ? "Pebble" : "Pebble (dev)"
  package_name = each.value

  # Removing an app from this file deletes it for good; its package name cannot be added back.
  deletion_policy = "DELETE"
  depends_on      = [google_project_service.apis]
}

# The google-services.json Firebase serves for one app lists every Android app in the project, so
# the release app's file, read once both apps exist, is the one the build needs.
data "google_firebase_android_app_config" "app" {
  provider   = google-beta
  project    = google_firebase_android_app.app["release"].project
  app_id     = google_firebase_android_app.app["release"].app_id
  depends_on = [google_firebase_android_app.app]
}

# The API's sender: it may send FCM messages and do nothing else.
resource "google_service_account" "fcm_sender" {
  provider     = google-beta
  project      = data.google_project.pebble.project_id
  account_id   = "fcm-sender"
  display_name = "Pebble API push sender"
  description  = "Key goes in FCM_SERVICE_ACCOUNT_JSON (docs/DEPLOY.md)."
  depends_on   = [google_project_service.apis]
}

resource "google_project_iam_member" "fcm_sender" {
  provider = google-beta
  project  = data.google_project.pebble.project_id
  role     = "roles/firebasecloudmessaging.admin"
  member   = "serviceAccount:${google_service_account.fcm_sender.email}"
}

# The API runs on our own machines, outside Google Cloud, so it cannot borrow a Google identity:
# it signs its token requests with this key. The key exists only in the state and the deploy
# secrets; nobody downloads it from the console.
#
# The organization Google made for the team account blocks service-account keys by default. This
# project alone is exempt, so the sender can have one; the block stays everywhere else. Setting the
# policy needs Org Policy Administrator on the organization, granted once by hand (README.md).
resource "google_org_policy_policy" "allow_sender_key" {
  provider = google-beta
  name     = "projects/${data.google_project.pebble.project_id}/policies/iam.disableServiceAccountKeyCreation"
  parent   = "projects/${data.google_project.pebble.project_id}"

  spec {
    rules {
      enforce = "FALSE"
    }
  }
  depends_on = [google_project_service.apis]
}

resource "google_service_account_key" "fcm_sender" {
  provider           = google-beta
  service_account_id = google_service_account.fcm_sender.name
  depends_on         = [google_org_policy_policy.allow_sender_key]
}
