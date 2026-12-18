import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Profile } from '../../src/features/account/Profile';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { accountFixture } from './complete-profile-fixture';

const mocks = vi.hoisted(() => ({ current: {} as Record<string, unknown>, facts: {} as Record<string, unknown>, toast: vi.fn() }));
vi.mock('../../src/auth/current', () => ({ useCurrent: () => mocks.current }));
vi.mock('../../src/ui/feedback', async importOriginal => ({ ...await importOriginal<typeof import('../../src/ui/feedback')>(), toast: mocks.toast }));
vi.mock('../../src/features/account/photos-client', () => ({
  galleryKey: (owner: string) => ['photo-gallery', owner],
  photosClient: {},
  useGallery: () => ({ data: { revision: 1, photos: [] }, isPending: false, isError: false, refetch: vi.fn() }),
  usePhotoUrl: () => ({ url: null, loading: false, failed: false }),
}));
vi.mock('../../src/features/matchmaking/useDatingPreferences', () => ({ useDatingPreferences: () => ({ snapshot: { profile: { intent: 'Something casual', style: 'Monogamy' } } }) }));
vi.mock('../../src/features/matchmaking/Preferences', () => ({ DatingPreferencesPanel: () => null }));
vi.mock('../../src/features/account/profile-client', async () => {
  const { defaultProfileCustomization } = await import('../../../shared/profile-customization');
  return { useProfileDetails: () => mocks.facts, useProfileCustomization: () => ({ query: { data: { revision: 0, customization: defaultProfileCustomization } }, value: defaultProfileCustomization, save: vi.fn() }) };
});
vi.mock('../../src/features/account/PhotoGallery', async importOriginal => ({ ...await importOriginal<typeof import('../../src/features/account/PhotoGallery')>(), PhotoGalleryPanel: () => null, DiscoverPhotos: () => null }));
vi.mock('../../src/features/account/ProfileCustomization', async importOriginal => ({ ...await importOriginal<typeof import('../../src/features/account/ProfileCustomization')>(), GardenShowcasePicker: () => null }));

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); };
  Element.prototype.scrollIntoView = vi.fn();
  mocks.current = { account: accountFixture({ username: 'synthetic', displayName: 'Synthetic', bio: 'Hi' }), session: { user: { id: 'owner' } }, busy: false, available: true, error: '', saveProfile: vi.fn(async () => true), reload: vi.fn() };
  mocks.facts = { details: { revision: 3, facts: { education: 'UC Berkeley', occupation: 'Barista', languages: [], visibility: { education: true, occupation: true, languages: false } } }, canWrite: true, busy: false, reload: vi.fn(), save: vi.fn(async () => true) };
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const editor = () => render(<QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={['/profile?section=basics']}><Profile/></MemoryRouter></QueryClientProvider>);

it('points at an empty prompt from inside the save bar', async () => {
  editor();
  fireEvent.change(screen.getByLabelText('Choose a prompt'), { target: { value: 'study-spot' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBe('Answer each prompt or remove it.');
  expect(alert.closest('.profile-save-bar')).not.toBeNull();
  await waitFor(() => expect(document.activeElement?.getAttribute('aria-invalid')).toBe('true'));
});

it('previews the unsaved draft as the real per-mode card', () => {
  editor();
  fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Drafty' } });
  fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
  const preview = within(screen.getByRole('dialog', { name: 'Preview' }));
  expect(preview.getByRole('heading', { level: 2, name: /^Drafty, \d+$/ })).toBeTruthy();
  expect(preview.getByText('Barista · Fixture campus')).toBeTruthy();
  expect(preview.queryByText('Looking for')).toBeNull();
  fireEvent.click(preview.getByRole('button', { name: 'Dating' }));
  expect(preview.getByText('Looking for')).toBeTruthy();
  expect(preview.getByText('Relationship style')).toBeTruthy();
  expect(preview.getByText('UC Berkeley')).toBeTruthy();
});

it('confirms a save with a toast', async () => {
  editor();
  fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Changed' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('Profile saved'));
});

it('hides the tab bar while editing on a phone', () => {
  const css = readFileSync('src/features/account/profile-customization.css', 'utf8');
  expect(css).toMatch(/\.shell:has\(\.profile-editor\) > \.app-navigation \{ display: none; \}/);
});
