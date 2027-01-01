# Event ingestion and API

Keep provider-specific parsing separate from the public response in `shared/events.ts`. Preserve source identity, schedule normalization and cancellation handling.

Test with saved synthetic examples. Verify that public reads cannot return attendee identities and blocked people stay out of private lists.
