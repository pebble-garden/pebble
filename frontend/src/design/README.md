# Pebble UI

Use this directory to change shared appearance and behavior. [Product design](../../../docs/DESIGN.md)
defines the visual rules. [UI plan](../../../docs/UI-PLAN.md) describes the routes and task flows.

## Review the design

Open [the standalone prototype](../../../prototypes/pebble.html) offline. Use its
state selector to review scenarios and Reset to start over. See [feature status](../../../docs/product/FEATURE-STATUS.md)
for integration progress. The HTML is independent of React.

## Color and typography

The [light launch tokens](tokens/launch.css) supply the approved white and crimson
palette. [The entry stylesheet](styles/launch.css) includes shared styles, mobile controls
and bundled DM Sans Variable. Import `@pebble/ui/launch.css` once in a redesigned
entry with a `#root` mount. It sets document-wide styles. Existing web and mobile
builds retain their own style entry points. The component test suite uses the launch entry and
adds [experimental Graphite overrides](../../tests/design/fixtures/palette.css). Keep those overrides
and sample content out of production.

- Use white for the canvas and cards. Quiet fills separate low-priority controls.
  Use neutral shadows, light dividers and decorative outlines. Inputs and other
  controls need a darker edge when the outline identifies what can be pressed.
- Reserve crimson for primary actions and focus. Apply it consistently across destinations. Selected chips use a pale tint with a dark label.
- Keep destructive actions separate from primary actions. Use status colors
  with text or icons that identify success, warning, information and failure.
- Keep pale blue and dark ink in the exceptions section. Use gradients only
  for text legibility over photos.

## Find the right file

| Change | Where |
| --- | --- |
| Palette and semantic color roles | [tokens/colors.css](tokens/colors.css) |
| Mobile canvas, text and bundled fonts | [tokens/mobile.css](tokens/mobile.css) |
| Font sizes, spacing, touch targets, radii, shadows, easing | [tokens/](tokens/) |
| Reset, shared controls and responsive dialog rules | [styles/](styles/) |
| Button, Card, Avatar, Input, Chip, Toggle, Modal, feedback, media and skeletons | [components/](components/) |
| Wordmark, interface icons, vertical spacing, empty and recovery states | [brand/](brand/), [icons/](icons/), [layouts/](layouts/), [patterns/](patterns/) |
| Public React exports | [index.ts](index.ts) |
| Browser fixtures and test themes | [tests/design/fixtures](../../tests/design/fixtures/) |

The entry points load the styles. Shared styles apply to both surfaces.
Only the mobile entry and browser fixtures load the mobile override and bundled fonts.
Keep screen layouts, feature data and permissions with their owner. Identity lookup lives in features/account/PersonPhoto.tsx
and boot HTML stays in mobile/startup. Import shared controls through the public entry.
The Garden renderer, public landing page and route-specific CSS stay in their existing folders.

## Public API

| Need | Exports | Usage |
| --- | --- | --- |
| Actions and identity | `Button`, `IconButton`, `Badge`, `Icon`, `Brand`, `Avatar` | Give icon buttons an accessible label. Use the avatar initial when a photo is missing. |
| Forms | `Input`, `SearchBar`, `Dropdown`, `Chip`, `Toggle`, `SegmentedControl` | Pass controlled values from the feature. The segmented control is a single-choice radio group. |
| Ranges | `Slider`, `RangeSlider`, `DatePicker`, `DateSelection` | Supply ordered numeric limits. Dates use local YYYY-MM-DD strings, an empty array, one day or two endpoints. |
| Overlays | `Popover`, `FilterPanel`, `ConfirmationDialog`, `PhotoViewer`, `Modal` | Pass the triggering element as the anchor. Keep pending filters in the owner until Apply. Confirmations focus Cancel. |
| People and events | `PersonRow`, `AvatarGroup`, `EventRow`, `ProfileCard` | Supply only permitted identities. Omit people on public pages. Rows become interactive when given `onOpen`. |
| Structure | `Page`, `PageHeader`, `Section`, `BottomNavigation`, `Card`, `Stack` | Page provides a scrolling region and a navigation slot. Mount links under a React Router provider. |
| Feedback | `MediaImage`, `PageSkeleton`, `BusyLabel`, `EmptyState`, `ResourceState`, `ErrorMessage`, `toast`, `Toaster` | Mount one toaster. Reserve it for brief confirmations. Keep recovery actions inline. |

`ActionButton` and `Empty` remain available for compatibility. Prefer `Button`
and `EmptyState` in new work. Use [the public entry](index.ts) through the
frontend alias. There is no separate package to install.

## Compose a screen

From a file under `src/features/<area>/`, use the public exports.

```tsx
import { Button, Card, Icon, Input, Stack } from '@pebble/ui'

export function NameForm({ saving, save }: { saving: boolean, save: (name: string) => void }) {
  return (
    <Card>
      <form onSubmit={event => {
        event.preventDefault()
        save(String(new FormData(event.currentTarget).get('name')))
      }}>
        <Stack gap="lg">
          <Input label="Display name" name="name" required autoComplete="nickname" />
          <Button type="submit" loading={saving} loadingText="Saving…" fullWidth>
            <Icon name="Check" /> Save changes
          </Button>
        </Stack>
      </form>
    </Card>
  )
}
```

- Buttons default to `type="button"`. Use `primary`, `secondary`, `ghost` or
  `destructive`, and `small`, `medium` or `large`. Supply an accessible label for icon-only actions.
- Use `Chip selected` for pressable choices and `Toggle` for a boolean switch.
  Pass controlled values and callbacks from the screen.
- Use anchored menus for short tasks, centered confirmations and full dialogs for deeper edits.
  The sheet variant remains for legacy screens. The OS owns native sharing.
- Use `ResourceState` for loading and retry, and `EmptyState` for a successful empty read.
  Keep mutation confirmation, retry safety and error recovery decisions in the feature.

## Maintaining the existing app styles

Choose tokens by role. For example, a primary action uses `--action-primary`
and `--on-action`. Its pressed color is `--action-pressed`. To change the whole
action family, adjust the terracotta swatches in `tokens/colors.css` and check
contrast in both app builds. The historical `--green` name aliases the terracotta action.
Use `--events` for forest green and `--dating` for Dating. Use `--background`,
`--surface`, `--border`, `--text-primary` and `--text-secondary` for neutral roles.

Use `--space-1` through `--space-6` and `--space-8` on the 4px scale.
Keep interactive targets at least 44px, default actions 48px and fields 52px.
Give keyboard users a visible focus indicator and respect reduced motion.
Exercise new variants in the unit or browser suite.

### Migration boundaries

The migration covered 24 product files importing ui/common and the separate feedback,
modal layer, skeleton and image re-exports. ActionButton and Empty retain their public
compatibility contracts. The native haptic hook, boot screen, pull gesture and account
photo lookup depend on the app. Entry styles and internal design imports are exempt
from the consumer import rule. Fixed warm surface, border, canvas and text roles
preserve existing shades even under mobile overrides. Keep illustration colors,
photo overlays and launch tokens separate.

The optional compact sign-in introduction is selected per build. For example run
`VITE_COMPACT_LOGIN=true pnpm --filter @pebble/frontend build:mobile` in a review
environment. Mobile ignores .env files. Unset it or pass false and rebuild to
restore the original copy. Flags are public and must never grant API access.

## Verify

```sh
pnpm verify
pnpm exec knip
pnpm --filter @pebble/frontend exec playwright install chromium
pnpm test:design
```

Run `pnpm test:design` for isolated component fixtures on port 6016 and
`pnpm test:review` for the built apps and standalone prototype. Inspect actual,
expected and diff images before changing [component snapshots](../../tests/design/snapshots).
Keep test assets and overrides out of application bundles.
