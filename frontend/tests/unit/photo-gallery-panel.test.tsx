import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { PhotoGalleryPanel } from '../../src/features/account/PhotoGallery'
import { ApiRequestError } from '../../src/auth/authorizedRequest'
import type { Gallery } from '../../../shared/photos'

const ids = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000003']
const gallery = (): Gallery => ({ revision: 3, photos: [{ id: ids[0]!, caption: null }, { id: ids[1]!, caption: 'old' }, { id: ids[2]!, caption: null }] })
const mocks = vi.hoisted(() => ({ add: vi.fn(), change: vi.fn(), caption: vi.fn(), state: null as Gallery | null }))
vi.mock('../../src/auth/current', () => ({ useCurrent: () => ({ session: { user: { id: 'u1' } } }) }))
vi.mock('../../src/features/account/photos-client', () => ({
  galleryKey: (owner: string) => ['photo-gallery', owner],
  photosClient: { add: mocks.add, change: mocks.change, caption: mocks.caption },
  useGallery: () => ({ data: mocks.state, isPending: false, isError: false, isFetching: false, isSuccess: true, refetch: vi.fn() }),
  usePhotoUrl: () => ({ url: 'blob:photo', loading: false, failed: false }),
}))

beforeEach(() => {
  mocks.add.mockReset(); mocks.change.mockReset(); mocks.caption.mockReset()
  mocks.state = gallery()
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
  URL.createObjectURL = () => 'blob:new'
  URL.revokeObjectURL = () => {}
})
// Unmounting an open sheet leaves an exit-animation copy and a pending history pop; let both settle.
afterEach(async () => { cleanup(); await new Promise(resolve => setTimeout(resolve, 250)) })

function panel() {
  render(<QueryClientProvider client={new QueryClient()}><PhotoGalleryPanel/></QueryClientProvider>)
}
function pick() {
  fireEvent.change(screen.getByLabelText('Choose a gallery photo'), { target: { files: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })] } })
}

it.each([
  [400, 'unsupported_photo', 'That file isn’t a photo we can use.'],
  [429, 'rate_limited', 'Photo limit reached. Try again later.'],
])('treats a %i upload rejection as definite and keeps Add photo available', async (status, code, message) => {
  mocks.add.mockRejectedValue(new ApiRequestError('server text', status, code))
  panel()
  pick()
  expect(await screen.findByText(message)).toBeTruthy()
  expect(screen.queryByAltText('New photo preview')).toBeNull()
  expect(screen.queryByText('Reload photos')).toBeNull()
  expect(screen.getByRole('button', { name: 'Add photo' })).toBeTruthy()
})

it('keeps the reload path for an uncertain upload failure', async () => {
  mocks.add.mockRejectedValue(new ApiRequestError('The photo could not be confirmed.', 503, 'unavailable'))
  panel()
  pick()
  expect(await screen.findByRole('button', { name: 'Reload photos' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Add photo' })).toBeNull()
})

it('saves a typed caption before making the photo the profile photo', async () => {
  mocks.caption.mockImplementation(async () => ({ ...gallery(), photos: gallery().photos.map((photo, index) => index === 1 ? { ...photo, caption: 'new' } : photo) }))
  mocks.change.mockRejectedValue(new ApiRequestError('stop', 503, 'unavailable'))
  panel()
  fireEvent.click(screen.getByRole('button', { name: 'Preview photo 2' }))
  fireEvent.change(screen.getByLabelText(/Caption/), { target: { value: 'new' } })
  fireEvent.click(screen.getByRole('button', { name: 'Make profile photo' }))
  await waitFor(() => expect(mocks.change).toHaveBeenCalled())
  expect(mocks.caption).toHaveBeenCalledWith(ids[1], 3, 'new')
  expect(mocks.change.mock.calls[0]![0]).toMatchObject({ action: 'move', photoId: ids[1], toPosition: 1, expectedRevision: 3 })
})

it('saves a typed caption when the sheet is closed', async () => {
  mocks.caption.mockResolvedValue(gallery())
  panel()
  fireEvent.click(screen.getByRole('button', { name: 'Preview photo 2' }))
  fireEvent.change(screen.getByLabelText(/Caption/), { target: { value: 'new' } })
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(mocks.caption).toHaveBeenCalledOnce())
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Close' })).toBeNull())
})

it('closes the preview sheet on browser Back and stays on the page', async () => {
  vi.useFakeTimers()
  const back = vi.spyOn(window.history, 'back')
  panel()
  fireEvent.click(screen.getByRole('button', { name: 'Preview photo 1' }))
  await act(async () => { vi.advanceTimersByTime(5) })
  expect(window.history.state?.photoPreview).toBe(true)
  expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
  await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')) })
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
  expect(back).not.toHaveBeenCalled()
  vi.useRealTimers()
})
