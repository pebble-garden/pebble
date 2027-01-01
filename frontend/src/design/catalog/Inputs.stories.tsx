import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import {
  Badge, Button, ConfirmationDialog, DatePicker, Dropdown, IconButton, Popover, RangeSlider,
  SearchBar, SegmentedControl, Slider, Stack, type DateSelection,
} from '@pebble/ui'

export default { title: 'Components/Selection' } satisfies Meta
type Story = StoryObj

function SearchExample() {
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState('Everyone')
  const people = ['Alex', 'Maya', 'Jordan', 'Kai'].filter((name, i) =>
    (group === 'Everyone' || i < 2) && name.toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <Stack className="catalog-narrow">
      <h2>Who’s going</h2>
      <SearchBar label="Search people" value={query} onChange={setQuery} />
      <SegmentedControl label="Guests" value={group} onChange={setGroup}
        options={['Everyone', 'Friends'].map(label => ({ label, value: label }))} />
      <div role="status">{people.join(', ') || 'No matching people'}</div>
    </Stack>
  )
}

function CalendarExample() {
  const [value, setValue] = useState<DateSelection>([])
  return (
    <Stack className="catalog-narrow">
      <h2>Choose dates</h2>
      <DatePicker value={value} onChange={setValue} initialDay="2027-01-05" marked={['2027-01-05', '2027-01-20']} />
      <output>{value.join(' – ') || 'Choose one day or two dates for a range.'}</output>
      <Button variant="secondary" disabled={!value.length} onClick={() => setValue([])}>Clear dates</Button>
    </Stack>
  )
}

function PreferencesExample() {
  const [age, setAge] = useState<[number, number]>([18, 26])
  const [size, setSize] = useState(4)
  return (
    <Stack className="catalog-narrow" gap="xl">
      <RangeSlider label="Age" value={age} onChange={setAge} min={18} max={40} minGap={2}
        format={number => number === 40 ? '40+' : String(number)} />
      <Slider label="Group size" min={2} max={12} value={size} onChange={setSize} />
      <div>
        <Dropdown label="Meeting time"><option>Any time</option><option>Weekdays</option><option>Weekends</option></Dropdown>
      </div>
    </Stack>
  )
}

function MenuExample() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [removed, setRemoved] = useState(false)
  return (
    <div className="catalog-row">
      <Badge tone={removed ? 'neutral' : 'accent'}>{removed ? 'Not attending' : 'You’re going'}</Badge>
      {removed ? <Button variant="secondary" onClick={() => setRemoved(false)}>Restore example</Button>
        : <IconButton label="Attendance options" icon="More" aria-expanded={!!anchor} aria-haspopup="dialog"
          onClick={event => setAnchor(event.currentTarget)} />}
      {anchor && <Popover title="Attendance" anchor={anchor} onClose={() => setAnchor(null)}>
        <Button variant="secondary" fullWidth onClick={() => { setAnchor(null); setConfirm(true) }}>I’m not going anymore</Button>
      </Popover>}
      {confirm && <ConfirmationDialog title="Change attendance?" confirmLabel="Remove me" destructive
        onClose={() => setConfirm(false)} onConfirm={() => { setConfirm(false); setRemoved(true) }}>
        <p>You’ll leave the list of people going to board game night.</p>
      </ConfirmationDialog>}
    </div>
  )
}

export const SearchAndSegments: Story = { render: () => <SearchExample /> }
export const Calendar: Story = { render: () => <CalendarExample /> }
export const SlidersAndDropdown: Story = { render: () => <PreferencesExample /> }
export const MenuAndConfirmation: Story = { render: () => <MenuExample /> }
