import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Avatar, AvatarGroup, Button, Chip, DatePicker, Dropdown, EventRow, IconButton, Input, PersonRow, ProfileCard, RangeSlider, SearchBar, Toggle } from '@pebble/ui'
import { ActionButton } from '../../src/ui/common'

afterEach(cleanup)

it('keeps actions out of form submission unless the owner opts in', () => {
  const submit = vi.fn(event => event.preventDefault())
  const click = vi.fn()
  render(
    <form onSubmit={submit}>
      <ActionButton secondary onClick={click}>Cancel</ActionButton>
      <Button loading loadingText="Saving…" onClick={click}>Save</Button>
      <Button type="submit">Send</Button>
    </form>,
  )
  const cancel = screen.getByRole('button', { name: 'Cancel' })
  expect(cancel.classList.contains('light')).toBe(true)
  fireEvent.click(cancel)
  const busy = screen.getByRole('button', { name: 'Saving…' })
  expect(busy.getAttribute('aria-busy')).toBe('true')
  fireEvent.click(busy)
  expect(click).toHaveBeenCalledTimes(1)
  expect(submit).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(submit).toHaveBeenCalledTimes(1)
})

it('associates the right instructions and live error with each field', () => {
  render(<><Input label="Name" hint="Visible to friends" /><Input label="Handle" hint="Unique" error="Already taken" /></>)
  screen.getByRole('textbox', { name: 'Name', description: 'Visible to friends' })
  const handle = screen.getByRole('textbox', { name: 'Handle', description: 'Unique Already taken' })
  expect(handle.getAttribute('aria-invalid')).toBe('true')
  expect(screen.getByRole('alert').textContent).toBe('Already taken')
})

it('exposes selection and disables controls through native fieldsets', () => {
  const change = vi.fn()
  render(<fieldset disabled><Chip selected onClick={change}>Gardening</Chip><Toggle label="Discovery" defaultChecked onChange={change} /></fieldset>)
  const chip = screen.getByRole('button', { name: 'Gardening', pressed: true })
  const toggle = screen.getByRole('switch', { name: 'Discovery', checked: true })
  expect(chip.matches(':disabled')).toBe(true)
  expect(toggle.matches(':disabled')).toBe(true)
})

it('falls back to an accessible initial after a failed image', () => {
  render(<Avatar name="Sam" url="https://example.test/photo" />)
  fireEvent.error(screen.getByRole('img', { name: 'Sam' }))
  expect(screen.getByRole('img', { name: 'Sam' }).textContent).toBe('S')
})

it('keeps search, icon actions and dropdown labels independent inside a form', () => {
  const submit = vi.fn(event => event.preventDefault())
  const update = vi.fn()
  render(<form onSubmit={submit}>
    <SearchBar label="Search events" value="game" onChange={update} />
    <Dropdown label="Category"><option>Games</option></Dropdown>
    <IconButton label="Search options" icon="More" />
  </form>)
  screen.getByRole('combobox', { name: 'Category' })
  fireEvent.click(screen.getByRole('button', { name: 'Search options' }))
  fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
  expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search events' }))
  expect(update).toHaveBeenCalledWith('')
  expect(submit).not.toHaveBeenCalled()
})

it('keeps both age handles at least two years apart and describes the open upper end', () => {
  const change = vi.fn()
  render(<RangeSlider label="Age" min={18} max={40} value={[20, 40]} minGap={2} onChange={change}
    format={v => v === 40 ? '40+' : String(v)} />)
  const lower = screen.getByRole('slider', { name: 'Minimum age' })
  const upper = screen.getByRole('slider', { name: 'Maximum age' })
  expect(upper.getAttribute('aria-valuetext')).toBe('40+')
  fireEvent.change(lower, { target: { value: '40' } })
  fireEvent.change(upper, { target: { value: '18' } })
  expect(change.mock.calls).toEqual([[[38, 40]], [[20, 22]]])
})

it('preserves leap days and starts a new selection after a completed date range', () => {
  const change = vi.fn()
  render(<DatePicker value={['2028-02-28', '2028-03-01']} onChange={change} marked={['2028-02-29']} />)
  const day = screen.getByRole('button', { name: /February 29, 2028, has events/, pressed: true })
  fireEvent.click(day)
  expect(change).toHaveBeenCalledWith(['2028-02-29'])
})

it('can show an attendance count without creating any attendee markup', () => {
  const { container } = render(<AvatarGroup count={23} />)
  expect(container.textContent).toBe('23 going')
  expect(screen.queryByRole('img')).toBeNull()
})

it('renders non-interactive rows without empty actions and opens a selected card once', () => {
  const open = vi.fn()
  render(<>
    <PersonRow name="Ada" detail="Biology" />
    <EventRow title="Board game night" organizer="Games club" place="Union" time="7 PM" />
    <ProfileCard kind="prompt" prompt="Best study spot" answer="The library." />
    <ProfileCard kind="event" artwork={null} title="Open mic" detail="Saturday" onOpen={open} />
  </>)
  expect(screen.getAllByRole('button')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: /Open mic/ }))
  expect(open).toHaveBeenCalledTimes(1)
})
