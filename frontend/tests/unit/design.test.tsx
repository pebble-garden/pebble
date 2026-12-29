import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Avatar, Button, Chip, Input, Toggle } from '../../src/design'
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
