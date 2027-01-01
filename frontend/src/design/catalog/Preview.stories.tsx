import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { Button, Chip, Icon, MediaImage, Stack } from '..'

export default { title: 'Patterns/Color in use' } satisfies Meta
type Story = StoryObj

const examples = {
  Friends: { name: 'Alex, 22', photo: '/pebble/alex.jpg', detail: 'Hiking and photography', action: 'Send request' },
  Dating: { name: 'Maya, 21', photo: '/pebble/maya.jpg', detail: 'Board games and cycling', action: 'Connect' },
  Events: { name: 'Campus photo walk', photo: null, detail: 'Saturday at 10 AM', action: 'View event' },
}

function FeatureExample() {
  const [feature, setFeature] = useState<keyof typeof examples>('Friends')
  const [showDetail, setShowDetail] = useState(false)
  const { name, photo, detail, action } = examples[feature]
  return (
    <Stack className="catalog-narrow" gap="lg">
      <h2>Feature preview</h2>
      <div role="group" aria-label="Choose a feature">
        {(['Friends', 'Dating', 'Events'] as const).map(item => (
          <Chip key={item} selected={feature === item} onClick={() => { setFeature(item); setShowDetail(false) }}>{item}</Chip>
        ))}
      </div>
      {photo
        ? <div className="catalog-photo">
            <MediaImage src={photo} alt="" />
            <h2>{name}</h2>
          </div>
        : <div className="catalog-event"><Icon name="Events" /><h3>{name}</h3></div>}
      <p className="catalog-detail">{detail}</p>
      <Button fullWidth onClick={() => setShowDetail(true)} disabled={showDetail}>{action}</Button>
      {showDetail && <p className="catalog-feedback" role="status">
        <Icon name="Check" />{photo ? 'Request previewed' : 'Meet at the library entrance. Bring a camera or your phone.'}
      </p>}
    </Stack>
  )
}

export const SharedActions: Story = { name: 'Shared actions (legacy comparison)', render: () => <FeatureExample /> }

export const Feedback: Story = {
  render: () => (
    <Stack className="catalog-narrow" gap="lg">
      <h2>Feedback</h2>
      {[
        ['success', 'Check', 'Changes saved'],
        ['warning', 'Clock', 'Your changes are still pending.'],
        ['info', 'Bell', 'New events are available nearby.'],
        ['text-error', 'Skip', 'This username is already taken.'],
      ].map(([tone, icon, message]) => (
        <p key={tone} className="catalog-feedback" style={{ color: `var(--${tone})` }}>
          <Icon name={icon} />{message}
        </p>
      ))}
    </Stack>
  ),
}
