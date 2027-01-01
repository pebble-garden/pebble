import type { Meta, StoryObj } from '@storybook/react-vite'
import { Button, Icon, Stack } from '..'

const meta = {
  title: 'Components/Button',
  component: Button,
  args: { children: 'Save changes', variant: 'primary', size: 'medium', loading: false, disabled: false, fullWidth: false },
  argTypes: {
    variant: { control: 'select', options: ['primary', 'secondary', 'ghost', 'destructive'] },
    size: { control: 'select', options: ['small', 'medium', 'large'] },
  },
} satisfies Meta<typeof Button>

export default meta
type Story = StoryObj<typeof meta>

export const Playground: Story = {}
export const States: Story = {
  render: () => (
    <Stack gap="xl">
      <h2>Actions</h2>
      <div className="catalog-row">
        <Button><Icon name="AddFriend" />Send request</Button>
        <Button variant="secondary">Cancel</Button>
        <Button variant="ghost">Skip</Button>
        <Button variant="destructive">Delete photo</Button>
      </div>
      <div className="catalog-row">
        <Button size="small">Done</Button>
        <Button disabled>Continue</Button>
        <Button loading loadingText="Saving…">Save changes</Button>
      </div>
      <Button size="large" fullWidth>Enter Pebble</Button>
    </Stack>
  ),
}
