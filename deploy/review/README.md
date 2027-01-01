# Static PR previews

Preview builds and publication are paused by default. When enabled, the
Static review workflow produces web and mobile files on disposable GitHub
runners. A fixed fictional event and signed-out responses replace network data.
The two builds have separate origins. Never enter credentials in a preview.
Forks get downloadable artifacts only. Design review uses the standalone
[HTML file](../../prototypes/pebble.html), which can be shared offline.

The shared dev server runs no publisher, preview process, database or container
for these builds. Real API integration tests run on the hosted dev runner.
Static files are portable. Serve each unpacked directory at its own origin with
SPA fallback and no API proxy.

## Enable external links

1. Use an existing isolated Netlify team dedicated to disposable previews. Keep
   production sites out of the account. Disable form detection, notifications
   and integrations. Check the team's quotas before activation.
2. Install the reviewed publisher workflow and deploy/review files on the
   default branch through the regular release process. GitHub dispatches
   workflow_run there. Do not run the publisher from a PR ref.
3. Create the static-previews environment restricted to the default branch.
   Give only this environment NETLIFY_AUTH_TOKEN for a dedicated service
   identity with access to that preview team alone. Set repository variables
   PREVIEW_TEAM to its slug and PREVIEW_PREFIX to a unique reserved lowercase
   suffix, using 3–32 letters, digits and hyphens. Only these sites are
   disposable: pr-N-web-SUFFIX.netlify.app and pr-N-mobile-SUFFIX.netlify.app.
4. Set the repository variable `STATIC_PREVIEWS_ENABLED` to `true` only when ready.
   Run Reconcile static previews manually once. Review links appear in the
   build summary. Confirm /revision.txt matches the PR head, refresh /explore,
   check the fictional listing, and verify /login is disabled. Push again
   and recheck the SHA. Close the PR and verify both sites disappear.

The publisher checks open dev PRs and the exact successful build SHA. It
repackages the ZIP in memory with fixed static headers and SPA redirects,
without executing PR code. Close and merge events trigger reconciliation.
A six-hour sweep retries missed cleanup. To suspend publication, clear
STATIC_PREVIEWS_ENABLED after removing outstanding preview sites and revoke the token.
Run `python3 -B deploy/review/test_publish.py` to verify the lifecycle offline.
See the [Netlify API](https://docs.netlify.com/api-and-cli-guides/api-guides/get-started-with-api/)
and [GitHub workflow events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows).
