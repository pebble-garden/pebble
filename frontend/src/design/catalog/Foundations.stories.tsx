import type { Meta, StoryObj } from '@storybook/react-vite'
import { Brand, Card, Icon, Stack } from '..'

export default { title: 'Foundations/Pebble' } satisfies Meta
type Story = StoryObj

const groups = [
  { title: 'Surfaces', roles: [
    ['Canvas', 'background'], ['Cards', 'surface'], ['Quiet fill', 'surface-soft'],
    ['Decorative outline', 'border'], ['Divider', 'divider'],
  ] },
  { title: 'Text and icons', roles: [
    ['Primary', 'text-primary'], ['Secondary', 'text-secondary'],
    ['Metadata', 'text-meta'], ['Disabled', 'text-disabled'],
  ] },
  { title: 'Actions', roles: [
    ['Primary action', 'action-primary'], ['Accent text', 'accent-text'], ['Hover and press', 'action-pressed'],
    ['Selected', 'action-soft'], ['Highlight', 'highlight'],
  ] },
  { title: 'Feedback', roles: [
    ['Destructive', 'action-destructive'], ['Success', 'success'],
    ['Warning', 'warning'], ['Information', 'info'],
  ] },
  { title: 'Exceptions only', roles: [
    ['Pale blue', 'exception-blue'], ['Dark ink', 'exception-ink'],
  ] },
]

export const Colors: Story = {
  render: () => {
    const tokens = getComputedStyle(document.documentElement)
    function swatchHex(role: string) {
      // Vite shortens some hex values in production CSS.
      const value = tokens.getPropertyValue(`--${role}`).trim().toUpperCase()
      return value.replace(/^#(.)(.)(.)$/, '#$1$1$2$2$3$3')
    }
    return (
      <Stack gap="xl">
        <div className="catalog-head">
          <h2>Pebble colors</h2>
          <small>Storybook preview</small>
        </div>
        {groups.map(({ title, roles }) => (
          <section className="palette-group" key={title}>
            <h3>{title}</h3>
            <div className="palette-grid">
              {roles.map(([label, role]) => (
                <div key={role} title={`--${role}`}>
                  <span className="catalog-swatch" style={{ background: `var(--${role})` }} />
                  <strong>{label}</strong>
                  <code>{swatchHex(role)}</code>
                </div>
              ))}
            </div>
          </section>
        ))}
      </Stack>
    )
  },
}

export const Typography: Story = {
  render: () => (
    <Stack gap="xl">
      <div className="catalog-brand"><Brand /></div>
      <Stack gap="sm">
        <code>DM Sans Variable · --font-display</code>
        <h2>Discover</h2>
        <h3>What we have in common</h3>
      </Stack>
      <Stack gap="sm">
        <code>DM Sans Variable · --font-body</code>
        <p>Find people who like the same things you do.</p>
        <p style={{ fontSize: 'var(--type-label)' }}>Weekly availability</p>
        <small style={{ fontSize: 'var(--type-caption)' }}>Shown to friends only</small>
      </Stack>
    </Stack>
  ),
}

export const SpacingAndSurfaces: Story = {
  render: () => (
    <Stack gap="xl">
      <h2>Spacing and surfaces</h2>
      <div className="catalog-grid">
        <Stack gap="md">
          {[1, 2, 3, 4, 5, 6, 8].map(step => (
            <div className="catalog-row" key={step}>
              <code>--space-{step}</code>
              <span className="catalog-rule" style={{ width: `var(--space-${step})` }} />
            </div>
          ))}
        </Stack>
        <Stack gap="lg">
          <Card><strong>Card</strong><br /><code>--radius-lg · --shadow-card</code></Card>
          <Card style={{ boxShadow: 'var(--shadow-float)' }}><strong>Floating panel</strong><br /><code>--shadow-float</code></Card>
        </Stack>
      </div>
    </Stack>
  ),
}

export const Icons: Story = {
  render: () => (
    <Stack gap="xl">
      <h2>Icons</h2>
      <div className="catalog-icon">
        {['Garden', 'Events', 'Discover', 'Messages', 'Profile', 'Friends', 'Dating', 'Activity', 'Settings', 'Search', 'Share', 'Bell', 'Clock', 'Location', 'Filter', 'Check', 'AddFriend', 'Edit', 'Back', 'More', 'Send', 'Star'].map(name => (
          <div key={name}><Icon name={name} /><code>{name}</code></div>
        ))}
      </div>
    </Stack>
  ),
}
