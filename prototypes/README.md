# Pebble prototypes

Open [pebble.html](pebble.html) locally in a browser. The file is standalone.
Choose iPhone or Samsung and use **Jump to** for sign-in, onboarding, Discover,
Events, Messages, Profile, Pebbles, a public link, exhausted results or the
daily limit. Reload to reset the sample session.

Review the [brief](BRIEF.md) and [developer handoff](HANDOFF.md). The
[Events and Food image](references/events-food-options.png) records options.
[Friends](archive/friends.html) and [Garden](archive/pebble-with-garden.html)
are archived explorations.

Keep examples fictional. Review controls, sample accounts, mock keyboards,
device frames and simulated share screens belong only in the prototype.

## Review and sharing

Share the standalone HTML file directly. Keep scripts, images and styles in
the file so it works offline. Use the reusable React components in Pebble UI
for production work. Run `pnpm test:review` from the root to compare the built
web directory, mobile sign-in and both device frames in the offline file.
The suite checks keyboard behavior and axe violations as well as screenshots.
CI uses Ubuntu 24.04 and pinned Chromium. Arch Linux has separate references
for its system fonts. Inspect actual, expected and diff images in the failure
artifact before committing intentional changes. Never regenerate them in CI.
