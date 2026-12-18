import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { createRef } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Profile, PhotoEditor, type PhotoEditorHandle } from '../../src/ui/Profile';
import { ProfileSettings } from '../../src/ui/Settings';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { ApiRequestError } from '../../src/auth/authorizedRequest';
import { accountFixture } from './complete-profile-fixture';

const primary = '00000000-0000-4000-8000-000000000001';
const mocks = vi.hoisted(() => ({ current: {} as Record<string, unknown>, gallery: {} as Record<string, unknown>, facts: {} as Record<string, unknown>, detailed: {} as Record<string, unknown>, add: vi.fn(), change: vi.fn() }));
vi.mock('../../src/ui/current', () => ({ useCurrent: () => mocks.current }));
vi.mock('../../src/features/account/photos-client', () => ({
  galleryKey: (owner: string) => ['photo-gallery', owner],
  photosClient: { add: mocks.add, change: mocks.change },
  useGallery: () => mocks.gallery,
  usePhotoUrl: () => ({ url: 'blob:saved', loading: false, failed: false }),
}));
vi.mock('../../src/features/account/useDetailedSettings', () => ({ useDetailedSettings: () => mocks.detailed }));
vi.mock('../../src/ui/Preferences', () => ({ DatingPreferencesPanel: () => null }));
// Customization has its own tests; these cover photo staging and saves.
vi.mock('../../src/features/account/profile-client', async () => {
  const { defaultProfileCustomization } = await import('../../../shared/profile-customization');
  return { useProfileDetails: () => mocks.facts, useProfileCustomization: () => ({ query: { data: { revision: 0, customization: defaultProfileCustomization } }, value: defaultProfileCustomization, save: vi.fn() }) };
});
vi.mock('../../src/ui/PhotoGallery', async importOriginal => ({ ...await importOriginal<typeof import('../../src/ui/PhotoGallery')>(), PhotoGalleryPanel: () => null }));
vi.mock('../../src/ui/ProfileCustomization', () => ({ AudienceSelect: () => null, GardenShowcasePicker: () => null, InterestOrderEditor: () => null, OwnProfilePreview: () => null, ProfileFinishCard: () => null, PromptsEditor: () => null, PromptCards: () => null }));

const upload = () => new File(['image'], 'photo.png', { type: 'image/png' });
const choose = (file = upload()) => fireEvent.change(screen.getByLabelText('Choose a photo'), { target: { files: [file] } });
const savePhoto = mocks.add, removePhoto = mocks.change, reloadPhoto = vi.fn(), saveAccount = vi.fn(), saveFacts = vi.fn();
const saved = (revision: number) => ({ revision, photos: [{ id: primary, caption: null }] });
const withCache = (node: ReactNode) => <QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>;
beforeEach(() => {
  vi.clearAllMocks();
  HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ revision: 2, timeZone: 'UTC', showAvailability: false })));
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:draft'), revokeObjectURL: vi.fn() }));
  savePhoto.mockResolvedValue(saved(5)); removePhoto.mockResolvedValue({ revision: 5, photos: [] });
  reloadPhoto.mockResolvedValue({ isSuccess: true });
  saveAccount.mockResolvedValue(true); saveFacts.mockResolvedValue(true);
  mocks.current = { account: accountFixture({ username: 'synthetic', displayName: 'Synthetic', bio: null }), session: { user: { id: 'owner' }, access_token: 'token' }, busy: false, available: true, error: '', saveProfile: saveAccount, reload: vi.fn() };
  mocks.gallery = { data: saved(4), isPending: false, isError: false, refetch: reloadPhoto };
  mocks.facts = { details: { revision: 3, facts: { education: '', occupation: '', languages: [], visibility: { education: false, occupation: false, languages: false } } }, canWrite: true, busy: false, reload: vi.fn(), save: saveFacts };
  mocks.detailed = { loading: false, snapshot: null, error: '', reload: vi.fn() };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function editor() { return render(withCache(<MemoryRouter initialEntries={['/profile?section=basics']}><Profile/></MemoryRouter>)); }

it('previews selection without a write and revokes its URL on Cancel', async () => {
  editor(); choose();
  await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledOnce());
  expect(savePhoto).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  expect(savePhoto).not.toHaveBeenCalled(); expect(saveAccount).not.toHaveBeenCalled();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:draft');
});

it('stages removal without a write and Cancel discards it', () => {
  editor(); fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
  expect(screen.getByText('Photo removal will be saved with Save changes.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  expect(savePhoto).not.toHaveBeenCalled();
});

it.each(['choose', 'remove'])('saves a staged %s only with Save changes using its selected revision', async kind => {
  editor(); const file = upload();
  if (kind === 'choose') choose(file); else fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
  expect(savePhoto).not.toHaveBeenCalled(); expect(removePhoto).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  if (kind === 'choose') await waitFor(() => expect(savePhoto).toHaveBeenCalledWith(file, 4, expect.any(String), primary));
  else await waitFor(() => expect(removePhoto).toHaveBeenCalledWith(expect.objectContaining({ action: 'remove', expectedRevision: 4, photoId: primary })));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull());
  expect(reloadPhoto).not.toHaveBeenCalled();
});

it('validates photos before staging and replaces/revokes previews', async () => {
  editor(); choose(new File(['text'], 'bad.txt', { type: 'text/plain' }));
  expect(screen.getByRole('alert').textContent).toContain('Choose a JPEG');
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  choose(); await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledOnce());
  choose(); await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledTimes(2));
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:draft');
  expect(savePhoto).not.toHaveBeenCalled();
});

it('blocks duplicate writes and Cancel during a pending save', async () => {
  let finish!: () => void;
  savePhoto.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(saved(5)); }));
  editor(); choose(); fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Saving…' }));
  expect(savePhoto).toHaveBeenCalledOnce();
  await act(async () => finish());
});

it('reports partial success and requires a successful read-only reload after an uncertain photo write', async () => {
  savePhoto.mockRejectedValueOnce(new Error('Disconnected'));
  reloadPhoto.mockResolvedValueOnce({ isSuccess: false });
  editor(); fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Changed' } }); choose();
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Profile details are saved.'));
  expect(saveAccount).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(savePhoto).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Reload saved photo and discard photo draft' }));
  await waitFor(() => expect(reloadPhoto).toHaveBeenCalledOnce());
  expect((screen.getByLabelText('Choose a photo') as HTMLInputElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Reload saved photo and discard photo draft' }));
  await waitFor(() => expect(screen.queryByText('Photo selection will be saved with Save changes.')).toBeNull());
  expect(savePhoto).toHaveBeenCalledOnce();
});

it('asks before Cancel throws away unsaved edits', () => {
  editor();
  fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Changed' } });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByRole('dialog', { name: 'Discard changes?' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
  expect((screen.getByLabelText('Display name') as HTMLInputElement).value).toBe('Changed');
});

it('closes without asking when nothing changed', () => {
  editor();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog', { name: 'Discard changes?' })).toBeNull();
});

it('guards the tab, and links elsewhere in the app, while there are unsaved edits', () => {
  const view = render(withCache(<MemoryRouter initialEntries={['/profile?section=basics']}><a href="/messages">Messages</a><Profile/></MemoryRouter>));
  const leave = () => fireEvent.click(view.getByText('Messages'));
  const unload = () => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };
  expect(unload()).toBe(false);
  fireEvent.change(view.getByLabelText('Display name'), { target: { value: 'Changed' } });
  expect(unload()).toBe(true);
  leave();
  expect(view.getByRole('dialog', { name: 'Discard changes?' })).toBeTruthy();
});

it('shows a clear photo rejection plainly, without asking to reload and without claiming nothing-changed details were saved', async () => {
  savePhoto.mockRejectedValueOnce(new ApiRequestError('Photo change limit reached. Try again later.', 429, 'rate_limited'));
  editor(); choose(); fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Photo change limit reached. Try again later.'));
  expect(screen.queryByRole('button', { name: 'Reload saved photo and discard photo draft' })).toBeNull();
  expect(screen.queryByText('Photo selection will be saved with Save changes.')).toBeNull();
});

it('keeps the error inside the save bar', async () => {
  savePhoto.mockRejectedValueOnce(new Error('Disconnected'));
  editor(); choose(); fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  const alert = await screen.findByRole('alert');
  expect(alert.closest('.profile-save-bar')).not.toBeNull();
});

it('does not overwrite a photo revision changed after selection', async () => {
  const view = editor(); choose();
  mocks.gallery = { ...mocks.gallery, data: saved(6) };
  view.rerender(withCache(<MemoryRouter initialEntries={['/profile?section=basics']}><Profile/></MemoryRouter>));
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  expect(savePhoto).not.toHaveBeenCalled(); expect(saveAccount).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toContain('Reload the saved photo');
});

it('does not write the photo when main profile or optional details fail', async () => {
  saveFacts.mockResolvedValueOnce(false);
  editor(); choose();
  fireEvent.change(screen.getByLabelText('Education (optional)'), { target: { value: 'School' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('The photo has not been changed.'));
  expect(savePhoto).not.toHaveBeenCalled();
  saveAccount.mockResolvedValueOnce(false);
  fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Changed' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(saveAccount).toHaveBeenCalledOnce());
  expect(savePhoto).not.toHaveBeenCalled();
});

it('keeps standalone photo upload immediate and separate from the profile draft', async () => {
  render(withCache(<PhotoEditor onSavingChange={vi.fn()}/>)); choose();
  fireEvent.click(screen.getByRole('button', { name: 'Upload photo' }));
  await waitFor(() => expect(savePhoto).toHaveBeenCalledOnce());
});

it('saves the matching setup preview through continue and blocks duplicate writes after an uncertain upload', async () => {
  const ref = createRef<PhotoEditorHandle>();
  savePhoto.mockRejectedValueOnce(new Error('Disconnected'));
  render(withCache(<PhotoEditor ref={ref}/>));
  choose();
  expect(screen.queryByRole('button', { name: 'Upload photo' })).toBeNull();
  expect(savePhoto).not.toHaveBeenCalled();
  await act(async () => {
    await expect(ref.current!.save()).rejects.toThrow('Disconnected');
  });
  expect(savePhoto).toHaveBeenCalledOnce();
  await act(async () => {
    await expect(ref.current!.save()).rejects.toThrow('Reload the photo before retrying.');
  });
  expect(savePhoto).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Reload photo before retrying' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Reload photo before retrying' })).toBeNull());
  await act(async () => { await ref.current!.save(); });
  expect(savePhoto).toHaveBeenCalledOnce();
});

it('offers the canonical sharing control in Privacy, not the unused legacy account flag', async () => {
  let schedule = { revision: 2, timeZone: 'UTC', showAvailability: false };
  vi.mocked(fetch).mockImplementation(async (_input, init) => {
    if (init?.method === 'PUT') {
      const body = JSON.parse(String(init.body));
      schedule = { revision: body.expectedRevision + 1, timeZone: body.timeZone, showAvailability: body.showAvailability };
    }
    return Response.json(schedule);
  });
  render(withCache(<MemoryRouter><ProfileSettings section="privacy"/></MemoryRouter>));
  expect(screen.getByText(/Both places use the same setting/)).toBeTruthy();
  expect(screen.queryByRole('switch', { name: 'Share availability' })).toBeNull();
  fireEvent.click(screen.getByText('Timezone & shared availability'));
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(screen.getByLabelText('Allow shared-time explanations')).toBeTruthy();
  expect(screen.getByText(/Matches can show times you’re both free/)).toBeTruthy();
  await waitFor(() => expect((screen.getByLabelText('Allow shared-time explanations') as HTMLInputElement).disabled).toBe(false));
  fireEvent.click(screen.getByLabelText('Allow shared-time explanations'));
  expect(vi.mocked(fetch).mock.calls.filter(call => call[1]?.method === 'PUT')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Save timezone & sharing' }));
  await screen.findByText('Timezone and sharing preference saved.');
  expect(schedule).toEqual({ revision: 3, timeZone: 'UTC', showAvailability: true });
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls.find(call => call[1]?.method === 'PUT')?.[1]?.body))).toEqual({ expectedRevision: 2, timeZone: 'UTC', showAvailability: true });
  expect(saveAccount).not.toHaveBeenCalled();
});
