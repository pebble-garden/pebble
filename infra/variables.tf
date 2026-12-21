variable "project_id" {
  description = "Id of the Firebase project made in the console (Project settings → General → Project ID). Set in terraform.tfvars."
  type        = string
}

variable "android_package" {
  description = "Application id of the release Android app. The dev build adds \".dev\" (applicationIdSuffix in frontend/android/app/build.gradle)."
  type        = string
  default     = "garden.pebble.android"
}
