terraform {
  required_version = ">= 1.8"

  required_providers {
    google-beta = {
      source  = "hashicorp/google-beta"
      version = "~> 7.0"
    }
  }

  # State stays on the machine that applies, in infra/terraform.tfstate (ignored by git). It holds
  # the FCM service account's private key, so treat the file as a secret.
}
