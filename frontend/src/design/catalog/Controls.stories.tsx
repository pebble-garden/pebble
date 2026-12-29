import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { Avatar, Button, Card, Chip, Input, Modal, Stack, Toaster, Toggle } from '..'
import { toast } from '../../ui/feedback'

export default { title: 'Components/Controls' } satisfies Meta
type Story = StoryObj

function Interests() {
  const [chosen, setChosen] = useState(['Hiking'])
  return (
    <div>
      {['Hiking', 'Gardening', 'Photography', 'Board games'].map(label => (
        <Chip
          key={label}
          selected={chosen.includes(label)}
          onClick={() => setChosen(current => current.includes(label)
            ? current.filter(item => item !== label) : [...current, label])}
        >
          {label}
        </Chip>
      ))}
    </div>
  )
}

export const Profile: Story = {
  render: () => (
    <Stack className="catalog-narrow" gap="lg">
      <h2>Your profile</h2>
      <Card>
        <div className="catalog-row">
          <Avatar name="Sam" />
          <h3>About you</h3>
        </div>
        <Input label="Display name" hint="The name people see." defaultValue="Sam" />
        <Input label="Username" defaultValue="sam!" error="Use letters, numbers, periods or underscores." />
      </Card>
      <Card>
        <Stack gap="sm">
          <h3>Interests</h3>
          <Interests />
          <Toggle label="Friends discovery" defaultChecked />
        </Stack>
      </Card>
    </Stack>
  ),
}

function DialogExample({ variant }: { variant: 'sheet' | 'full' }) {
  const [open, setOpen] = useState(false)
  const title = variant === 'sheet' ? 'Filter events' : 'Edit interests'
  return (
    <>
      <Button onClick={() => setOpen(true)}>{title}</Button>
      {open && <Modal variant={variant} title={title} close={() => setOpen(false)}>
        {variant === 'sheet'
          ? <label>Category<select defaultValue="" onChange={() => setOpen(false)}><option value="">All events</option><option>Outdoors</option><option>Music</option></select></label>
          : <><Interests /><Button onClick={() => setOpen(false)}>Done</Button></>}
      </Modal>}
    </>
  )
}

export const Dialog: Story = { render: () => <DialogExample variant="full" /> }
export const BottomSheet: Story = { render: () => <DialogExample variant="sheet" /> }
export const Toast: Story = {
  render: () => <><Toaster /><Button onClick={() => toast('Changes saved')}>Show confirmation</Button></>,
}
