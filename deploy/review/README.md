# Static review host

Use a dedicated, disposable static host. No application database, API, mail,
push service, production tunnel, repository checkout or Actions runner belongs
on this machine. The publisher only reads GitHub and writes local files.
nginx sees the output read-only. Install trusted versions of these files
outside any checkout. Never execute an uploaded build on the host.

## Enable

1. Reserve a wildcard on an independent review domain. Keep preview cookies
   separate from every Pebble site. Configure wildcard TLS at the edge and
   forward the original Host through a dedicated tunnel to 127.0.0.1:18444.
   Add design.pebble.garden separately with its own DNS record and HTTPS
   certificate. Leave all existing production and dev records untouched.
2. Install Python 3.11+, gh, Docker Compose v2 and these files. Create
   /srv/reviews owned by an unprivileged publisher with mode 0755. Use
   umask 022. Give only that process a fine-grained token for this repository
   with Actions, Contents and Pull requests read access via GH_TOKEN in a
   protected service environment. Keep it outside the document root.
3. For a domain like reviews.example.net set the repository variable
   REVIEW_DOMAIN to reviews.example.net and set the host shell variable
   `export REVIEW_HOST_PATTERN='reviews[.]example[.]net'`. From this directory
   run `docker compose up -d`. Schedule `python3 -B /opt/review/publish.py`
   once per minute under the publisher account. Alert on nonzero exit,
   disk usage and stale revision.txt. Use a disk quota for the review volume.
4. Merge the catalog checks before enabling publication. A successful dev
   push through check and verify-dev supplies verified-catalog. The newest
   verified dev tip replaces the design symlink atomically. No main job
   publishes to this host. The preview workflow builds the PR head without
   secrets on disposable GitHub runners and links its origins in the job
   summary. Forks get offline artifacts only. The poller only publishes
   successful same-repository builds for open PRs targeting dev. A push
   cancels older builds. The previous revision stays until a replacement
   succeeds. Closing or merging removes all three surfaces on the next poll.

## Verify and roll back

Run `python3 -B deploy/review/test_publish.py` from the repository root.
Check /revision.txt over HTTPS against the exact SHA at design.pebble.garden
and on web-N, mobile-N and storybook-N under the wildcard. Refresh
/?path=/story/screens-mobile--events, inspect DM Sans and images, and open
Filter events. Check /explore for the fictional chess listing, /login for
disabled inputs and the PR link. Review builds are untrusted. Use a clean
browser profile without credentials. The mobile preview is signed out.
Signed-in flows run only in disposable E2E. Confirm POST returns 405,
a different PR has isolated storage, a second push updates revision.txt
and closed PR URLs return 404.

To roll back, create /srv/reviews/hold-design, then from /srv/reviews run
`ln -s design-REVIEWED_SHA rollback && mv -Tf rollback design` with a retained
revision. Check the URL and revision. Remove hold-design to resume. Retain
the last known good design release when pruning old directories. To suspend
all previews, disable the wildcard route and stop the timer. Keep the
catalog route separate.
