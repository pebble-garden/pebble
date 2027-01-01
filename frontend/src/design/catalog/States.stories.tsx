import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { Button, EmptyState, PageSkeleton, ResourceState, Stack, type SkeletonView } from '..'

export default { title: 'Patterns/Service states' } satisfies Meta
type Story = StoryObj

function Inbox() {
  const [failed, setFailed] = useState(false)
  return (
    <Stack className="catalog-narrow">
      <h2>Messages</h2>
      {failed ? (
        <ResourceState loading={false} error="Messages couldn’t load. Check your connection." reload={() => setFailed(false)} />
      ) : (
        <EmptyState icon="Messages" title="No messages yet" text="Your conversations will appear here."
          action={<Button variant="secondary" onClick={() => setFailed(true)}>Refresh</Button>} />
      )}
    </Stack>
  )
}

export const EmptyAndRetry: Story = { render: () => <Inbox /> }
export const Loading: StoryObj<typeof PageSkeleton> = {
  args: { view: 'inbox' },
  argTypes: { view: { control: 'select', options: ['inbox', 'chat', 'profile', 'settings', 'event', 'events', 'discover', 'garden', 'list'] satisfies SkeletonView[] } },
  render: args => <PageSkeleton view={args.view} />,
}
