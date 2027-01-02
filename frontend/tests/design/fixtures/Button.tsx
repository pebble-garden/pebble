import { Button, Icon, Stack } from '@pebble/ui'

export const Playground = () => <Button>Save changes</Button>
export const States = () => (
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
)
