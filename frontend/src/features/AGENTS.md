# Features

Each area owns its screens, API client, permissions, mutations and feature styles. Keep common presentation in `@pebble/ui`. Validate responses against `shared/`.

Model a failed read separately from an empty result. After a write with an uncertain outcome, reconcile before allowing another attempt.

Test recovery, expired state and account changes in the relevant frontend unit tests.
