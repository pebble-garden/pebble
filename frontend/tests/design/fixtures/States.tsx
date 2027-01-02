import { useState } from 'react'
import { Button, EmptyState, PageSkeleton, ResourceState, Stack } from '@pebble/ui'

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

export const EmptyAndRetry = () => <Inbox />
export const Loading = () => <PageSkeleton view="inbox" />
