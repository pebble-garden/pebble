output "project_id" {
  value = data.google_project.pebble.project_id
}

output "google_services_json" {
  description = "Contents of frontend/android/app/google-services.json. Its API keys ship inside the app and are not secrets."
  value       = base64decode(data.google_firebase_android_app_config.app.config_file_contents)
}

output "fcm_service_account_json" {
  description = "The value of FCM_SERVICE_ACCOUNT_JSON: the sender's key file, on one line."
  value       = jsonencode(jsondecode(base64decode(google_service_account_key.fcm_sender.private_key)))
  sensitive   = true
}
