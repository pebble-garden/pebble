import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiRequestError } from '../../src/auth/authorizedRequest'
import { Blocklist, SafetyActions } from '../../src/features/account/Safety'

const client = vi.hoisted(() => ({ blocks: vi.fn(), blockState: vi.fn(), block: vi.fn(), unblock: vi.fn(), report: vi.fn(), receipt: vi.fn() }))
vi.mock('../../src/features/account/safety-client', () => ({ safetyClient: client }))

const id = 'a1111111-0000-4000-8000-000000000001'
const other = 'b2222222-0000-4000-8000-000000000002'
const receipt = (requestId: string) => ({ id: other, requestId, targetId: id, receivedAt: '2026-12-01T10:00:00.000Z' })
const offline = () => new ApiRequestError('This service is unavailable. Try again.', 0, 'network')
const RECEIVED = 'Your report was received. This does not guarantee a moderation action.'

beforeEach(() => {
  for (const call of Object.values(client)) call.mockReset()
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
})
// Unmounting an open sheet leaves a copy behind for its exit animation; let it go.
afterEach(async () => { cleanup(); await new Promise(resolve => setTimeout(resolve, 250)) })

async function openSheet(blocked = false) {
  client.blockState.mockResolvedValue({ userId: id, blocked })
  render(<SafetyActions id={id} name="Hank" />)
  fireEvent.click(screen.getByRole('button', { name: 'Block or report' }))
  await screen.findByRole('button', { name: blocked ? 'Unblock account' : 'Block account' })
}
const send = () => fireEvent.click(screen.getByRole('button', { name: 'Send report' }))
const formLocked = () => (screen.getByRole('button', { name: 'Send report' }).closest('fieldset') as HTMLFieldSetElement).disabled
const alertText = async () => (await screen.findByRole('alert')).textContent

it('blocks only after a confirmation, then reads the state again and tells the app that matching changed', async () => {
  const changed = vi.fn()
  window.addEventListener('pebble:matching-changed', changed)
  await openSheet()
  expect(client.blockState).toHaveBeenCalledExactlyOnceWith(id, expect.any(AbortSignal))
  client.block.mockResolvedValue({ userId: id, blocked: true })
  client.blockState.mockResolvedValue({ userId: id, blocked: true })

  fireEvent.click(screen.getByRole('button', { name: 'Block account' }))
  expect(screen.getByText('Prevent new contact actions from this account?')).toBeTruthy()
  expect(client.block).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Block' }))

  expect(await screen.findByRole('button', { name: 'Unblock account' })).toBeTruthy()
  expect(client.block).toHaveBeenCalledExactlyOnceWith(id)
  expect(client.unblock).not.toHaveBeenCalled()
  expect(client.blockState).toHaveBeenCalledTimes(2)
  expect(changed).toHaveBeenCalledOnce()
  window.removeEventListener('pebble:matching-changed', changed)
})

it('unblocks someone who is blocked, and leaves them blocked when the confirmation is cancelled', async () => {
  await openSheet(true)
  fireEvent.click(screen.getByRole('button', { name: 'Unblock account' }))
  expect(screen.getByText('Allow future contact actions again?')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(client.unblock).not.toHaveBeenCalled()

  client.unblock.mockResolvedValue(null)
  client.blockState.mockResolvedValue({ userId: id, blocked: false })
  fireEvent.click(screen.getByRole('button', { name: 'Unblock account' }))
  fireEvent.click(screen.getByRole('button', { name: 'Unblock' }))
  expect(await screen.findByRole('button', { name: 'Block account' })).toBeTruthy()
  expect(client.unblock).toHaveBeenCalledExactlyOnceWith(id)
  expect(client.block).not.toHaveBeenCalled()
})

it('shows why a block failed and reads the state again', async () => {
  await openSheet()
  client.block.mockRejectedValue(new ApiRequestError('This account does not exist.', 404, 'not_found'))
  fireEvent.click(screen.getByRole('button', { name: 'Block account' }))
  fireEvent.click(screen.getByRole('button', { name: 'Block' }))
  expect(await alertText()).toBe('This account does not exist.')
  expect(await screen.findByRole('button', { name: 'Block account' })).toBeTruthy()
  expect(client.blockState).toHaveBeenCalledTimes(2)
})

it('sends a report with the chosen reason and the words as typed, once', async () => {
  await openSheet()
  client.report.mockImplementation(async (report: { requestId: string }) => receipt(report.requestId))
  fireEvent.click(screen.getByLabelText('Safety concern'))
  fireEvent.change(screen.getByLabelText('Details (optional)'), { target: { value: ' They followed me.\n' } })
  send()
  expect((await screen.findByRole('status')).textContent).toBe(RECEIVED)
  expect(client.report).toHaveBeenCalledExactlyOnceWith({ requestId: expect.stringMatching(/^[0-9a-f-]{36}$/), targetId: id, reason: 'Safety concern', context: ' They followed me.\n' })
  expect(screen.queryByRole('button', { name: 'Send report' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Check report receipt' })).toBeNull()
})

it('keeps the form open when the API refuses a report, and sends the same report again under the same id', async () => {
  await openSheet()
  client.report.mockRejectedValueOnce(new ApiRequestError('You have sent 5 reports in the last hour. Try again later.', 429, 'report_limit', { availableAt: '2026-12-01T11:00:00.000Z' }, 1800))
    .mockImplementationOnce(async (report: { requestId: string }) => receipt(report.requestId))
  send()
  expect(await alertText()).toBe('You have sent 5 reports in the last hour. Try again later.')
  expect(formLocked()).toBe(false)
  expect(screen.queryByRole('button', { name: 'Check report receipt' })).toBeNull()

  send()
  expect((await screen.findByRole('status')).textContent).toBe(RECEIVED)
  expect(client.report).toHaveBeenCalledTimes(2)
  expect(client.report.mock.calls[1]![0]).toEqual(client.report.mock.calls[0]![0])
})

it('sends changed words under a new id', async () => {
  await openSheet()
  client.report.mockRejectedValueOnce(new ApiRequestError('Some fields are missing or invalid.', 400, 'invalid_request'))
    .mockImplementationOnce(async (report: { requestId: string }) => receipt(report.requestId))
  fireEvent.change(screen.getByLabelText('Details (optional)'), { target: { value: 'First words' } })
  send()
  await alertText()
  fireEvent.change(screen.getByLabelText('Details (optional)'), { target: { value: 'Other words' } })
  send()
  await screen.findByRole('status')
  const [first, second] = client.report.mock.calls.map(([report]) => report as { requestId: string, context: string })
  expect([first!.context, second!.context]).toEqual(['First words', 'Other words'])
  expect(second!.requestId).not.toBe(first!.requestId)
})

it.each([
  ['got no answer', offline()],
  ['failed on the server', new ApiRequestError('Something went wrong. Please try again.', 500, 'internal_error')],
  ['was answered with something else than the API’s answer', new ApiRequestError('Received an unexpected response. Try again.', 200, 'invalid_response')],
  ['failed outside the request', new Error('Unexpected')],
])('locks the form until the receipt is checked when a send %s, and shows the report as received when it did arrive', async (_what, failure) => {
  await openSheet()
  client.report.mockRejectedValue(failure)
  send()
  expect(await alertText()).toBe(failure.message)
  expect(formLocked()).toBe(true)

  client.receipt.mockImplementation(async (requestId: string) => receipt(requestId))
  fireEvent.click(screen.getByRole('button', { name: 'Check report receipt' }))
  expect((await screen.findByRole('status')).textContent).toBe(RECEIVED)
  expect(client.receipt).toHaveBeenCalledExactlyOnceWith(client.report.mock.calls[0]![0].requestId)
  expect(client.report).toHaveBeenCalledOnce()
  expect(screen.queryByRole('button', { name: 'Check report receipt' })).toBeNull()
})

it('opens the form again when the receipt check finds that the report never arrived', async () => {
  await openSheet()
  client.report.mockRejectedValueOnce(offline()).mockImplementationOnce(async (report: { requestId: string }) => receipt(report.requestId))
  client.receipt.mockRejectedValue(new ApiRequestError('No report was received under this id.', 404, 'not_found'))
  send()
  fireEvent.click(await screen.findByRole('button', { name: 'Check report receipt' }))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('That report was not received. You can send it again.'))
  expect(formLocked()).toBe(false)
  expect(screen.queryByRole('button', { name: 'Check report receipt' })).toBeNull()

  send()
  expect((await screen.findByRole('status')).textContent).toBe(RECEIVED)
  expect(client.report.mock.calls[1]![0]).toEqual(client.report.mock.calls[0]![0])
})

it('keeps the form locked while the receipt cannot be checked', async () => {
  await openSheet()
  client.report.mockRejectedValue(offline())
  client.receipt.mockRejectedValue(new ApiRequestError('Something went wrong. Please try again.', 500, 'internal_error'))
  send()
  fireEvent.click(await screen.findByRole('button', { name: 'Check report receipt' }))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Something went wrong. Please try again.'))
  expect(formLocked()).toBe(true)
  expect(screen.getByRole('button', { name: 'Check report receipt' })).toBeTruthy()
  expect(client.report).toHaveBeenCalledOnce()
})

it('lists the blocked accounts and unblocks one after a confirmation', async () => {
  const blocks = [{ userId: id, blockedAt: '2026-12-02T10:00:00.000Z' }, { userId: other, blockedAt: '2026-12-01T10:00:00.000Z' }]
  client.blocks.mockResolvedValueOnce(blocks).mockResolvedValueOnce([blocks[1]])
  client.unblock.mockResolvedValue(null)
  render(<Blocklist />)
  expect(await screen.findByText('Account a1111111')).toBeTruthy()
  expect(screen.getByText('Account b2222222')).toBeTruthy()

  fireEvent.click(screen.getAllByRole('button', { name: 'Unblock' })[0]!)
  const sheet = within(screen.getByRole('dialog'))
  expect(sheet.getByText('They can make new contact requests. Previous connections won’t be restored.')).toBeTruthy()
  expect(client.unblock).not.toHaveBeenCalled()
  fireEvent.click(sheet.getByRole('button', { name: 'Unblock' }))

  await waitFor(() => expect(screen.queryByText('Account a1111111')).toBeNull())
  expect(await screen.findByText('Account b2222222')).toBeTruthy()
  expect(client.unblock).toHaveBeenCalledExactlyOnceWith(id)
  expect(client.blocks).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('says so when nobody is blocked, and offers a reload when the list cannot be read', async () => {
  client.blocks.mockResolvedValueOnce([])
  const first = render(<Blocklist />)
  expect(await screen.findByText('No blocked accounts.')).toBeTruthy()
  first.unmount()

  client.blocks.mockRejectedValueOnce(offline()).mockResolvedValueOnce([])
  render(<Blocklist />)
  expect(await alertText()).toBe('This service is unavailable. Try again.')
  fireEvent.click(screen.getByRole('button', { name: 'Reload saved data' }))
  expect(await screen.findByText('No blocked accounts.')).toBeTruthy()
})
