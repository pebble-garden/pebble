# Pebble design system

Use this directory to change shared appearance and behavior. [Product design](../../../docs/DESIGN.md)
defines the visual rules. [UI plan](../../../docs/UI-PLAN.md) describes the routes and task flows.

## Browse the controls

Run from the repository root with Node 22 and the pinned pnpm version.

```sh
pnpm install --frozen-lockfile
pnpm storybook
```

Open [the local catalog](http://127.0.0.1:6006/?path=/story/foundations-pebble--colors).
The examples use local assets and state, so no account, API or database is needed.
Try changing a button variant in Controls, choosing interests, or dismissing a sheet with Escape.

## Storybook color and typography preview

The catalog previews a proposed palette. Its [palette stylesheet](catalog/palette.css)
loads only in Storybook. Production web and mobile continue to use the product
tokens below. The [typography preview](http://127.0.0.1:6006/?path=/story/foundations-pebble--typography)
uses bundled DM Sans Variable for headings, body, labels and controls. The
[catalog stylesheet](catalog/catalog.css) points the display role at the body
family. Sizes, weights and the Pebble wordmark remain unchanged.

- Use white for the canvas and cards. Quiet fills separate low-priority controls.
  Use neutral shadows, light dividers and decorative outlines. Inputs and other
  controls need a darker edge when the outline identifies what can be pressed.
- Reserve crimson for primary actions and focus. Friends, Dating and Events
  share this treatment. Selected chips use a pale tint with a dark label.
- Keep destructive actions separate from primary actions. Use status colors
  with text or icons that identify success, warning, information and failure.
- Keep pale blue and dark ink in the exceptions section. Use gradients only
  for text legibility over photos.

Compare [actions across features](http://127.0.0.1:6006/?path=/story/patterns-color-in-use--shared-actions)
and [status examples](http://127.0.0.1:6006/?path=/story/patterns-color-in-use--feedback).

### Compare proposed styles

Use the appearance and shape menus in the Storybook toolbar. Light and Rounded
are the defaults. [Try Graphite with Refined](http://127.0.0.1:6006/?path=/story/patterns-color-in-use--shared-actions&globals=appearance:graphite;shape:refined)
to review the darker surfaces, sharper corners and larger body text.
See [review questions](../../../docs/DESIGN.md#proposals-for-review) for the
remaining decisions. Keep these experiments inside the catalog.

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
| Interactive examples and catalog-only CSS | [catalog/](catalog/) |

The entry points load the styles. Shared styles apply to both surfaces.
Only the mobile entry and catalog load the mobile override and bundled fonts.
Keep screen layouts, feature data and permissions with their owner. Identity lookup
and boot HTML still live in `src/ui/`. Existing `ui/common` imports remain valid.
The Garden renderer, public landing page and route-specific CSS stay in their existing folders.

## Compose a screen

From a file under `src/features/<area>/`, use the public exports.

```tsx
import { Button, Card, Icon, Input, Stack } from '../../design'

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
- Use `Modal variant="sheet"` for short tasks and the default full dialog for deeper edits.
- Use `ResourceState` for loading and retry, and `EmptyState` for a successful empty read.
  Keep mutation confirmation, retry safety and error recovery decisions in the feature.

## Change the product look

Choose tokens by role. For example, a primary action uses `--action-primary`
and `--on-action`. Its pressed color is `--action-pressed`. To change the whole
action family, adjust the terracotta swatches in `tokens/colors.css` and check
contrast in both app builds. The historical `--green` name aliases the terracotta action.
Use `--events` for forest green and `--dating` for Dating. Use `--background`,
`--surface`, `--border`, `--text-primary` and `--text-secondary` for neutral roles.

Use `--space-1` through `--space-6` and `--space-8` on the 4px scale.
Keep interactive targets at least 44px, default actions 48px and fields 52px.
Give keyboard users a visible focus indicator and respect reduced motion.
Add examples for new variants and states in a `*.stories.tsx` file.

## Verify

```sh
pnpm verify
pnpm exec knip
pnpm --filter @pebble/frontend exec playwright install chromium
pnpm test:design
```

`pnpm storybook:build` produces `frontend/dist/storybook/` separately from the two product builds.
`pnpm test:design` builds it and serves it locally for Chromium on port 6016.
Tests cover every story at 320px, actions and choices, focus return, reduced motion
contrast, feature action colors and three screenshot baselines. For intentional changes, inspect the diffs and
review the output of `pnpm test:design --update-snapshots` in
[tests/design/snapshots](../../tests/design/snapshots). The baselines use Linux Chromium.
