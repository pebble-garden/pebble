import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MyUsage, UsageSummary, UsageUser } from '../../../shared/usage'
import { setSession } from '../../src/auth/session-store'
import Dashboard from '../../src/web/Dashboard'
import { refusal as refused } from './api-responses'

// A stand-in for the API on the dashboard's own origin. Nothing below the page is replaced.
const api = { signedIn: false, limited: false, session: null as Promise<Response> | null, pages: null as Map<string, Response> | null, calls: vi.fn() }
const days = Array.from({ length: 30 }, (_, index) => new Date(Date.UTC(2025, 11, 3 + index)).toISOString().slice(0, 10))
const summary: UsageSummary = {
  generatedAt: '2026-01-01T00:00:00.000Z', totalUsers: 3, onlineNow: 1, activeToday: 1, active7d: 2, active30d: 3,
  minutesTotal: 120, profileOpensTotal: 4, messagesTotal: 5, messages24h: 1, messages7d: 2,
  series: days.map(day => ({ day, activeUsers: 1, minutes: 4, profileOpens: 0 })),
}
const mine: MyUsage = {
  minutesUsed: 42, daysActive: 3, profileOpens: 1, messagesSent: 2, messagesReceived: 3, lastSeenAt: null,
  series: days.map(day => ({ day, minutes: 1, profileOpens: 0 })),
}
const person = (id: number, changes: Partial<UsageUser>): UsageUser => ({
  id: `00000000-0000-4000-8000-00000000000${id}`, username: `person${id}`, displayName: `Person ${id}`, joinedAt: '2025-12-01T00:00:00.000Z',
  lastSeenAt: null, online: false, minutesUsed: 0, daysActive: 0, profileOpens: 0, messagesSent: 0, messagesReceived: 0, hasPhoto: false, ...changes,
})

async function answer(url: string, init: RequestInit = {}) {
  api.calls(url, init)
  if (url === '/api/usage/summary') return Response.json(summary)
  if (url === '/api/auth/get-session') return api.session ?? Response.json(api.signedIn ? { session: { id: 'session-1' }, user: { id: 'user-1', email: 'member@example.test' } } : null)
  if (url === '/api/auth/sign-in/email') {
    if (api.limited) return Response.json({ code: 'RATE_LIMITED', message: 'Too many requests. Please try again later.' }, { status: 429, headers: { 'Retry-After': '300' } })
    const { password } = JSON.parse(String(init.body)) as { password: string }
    if (password !== 'The-right-password-1') return Response.json({ code: 'INVALID_EMAIL_OR_PASSWORD', message: 'Invalid email or password' }, { status: 401 })
    api.signedIn = true
    return Response.json({ redirect: false, token: 'session-token', user: { id: 'user-1' } })
  }
  if (url === '/api/auth/sign-out') { api.signedIn = false; return Response.json({ success: true }) }
  if (!api.signedIn) return refused(401, 'unauthenticated', 'Sign in to continue.')
  if (url === '/api/usage') return Response.json(mine)
  if (url.startsWith('/api/usage/admin/users') && api.pages) return api.pages.get(url) ?? refused(404, 'not_found', 'Not found.')
  return refused(403, 'not_admin', 'This account does not have dashboard access.')
}

beforeEach(() => {
  api.signedIn = false
  api.limited = false
  api.session = null
  api.pages = null
  api.calls.mockReset()
  vi.stubGlobal('fetch', vi.fn(answer))
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => { cleanup(); setSession(null); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

async function signIn(password: string) {
  fireEvent.change(await screen.findByLabelText('Email'), { target: { value: ' member@example.test ' } })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } })
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
}

it('asks the API who is signed in before it offers its form', async () => {
  render(<Dashboard />)
  expect(screen.getByText('Checking sign-in…')).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Sign in' })).toBeNull()
  expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy()
  expect(screen.queryByText('Checking sign-in…')).toBeNull()
  expect(api.calls).toHaveBeenCalledWith('/api/auth/get-session', expect.objectContaining({ method: 'GET', credentials: 'same-origin' }))
})

it('signs in on its own origin, shows the person’s numbers and signs out again', async () => {
  render(<Dashboard />)
  await signIn('A-wrong-password-1')
  expect((await screen.findByRole('alert')).textContent).toBe('Those details did not work.')
  await signIn('The-right-password-1')
  expect(await screen.findByRole('heading', { name: 'Your activity' })).toBeTruthy()
  expect(await screen.findByText('42m')).toBeTruthy()
  expect(await screen.findByText(/only visible to Pebble admins/)).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Sign in' })).toBeNull()
  const sent = api.calls.mock.calls.filter(([url]) => url === '/api/auth/sign-in/email').at(-1)![1] as RequestInit
  expect(sent).toMatchObject({ method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } })
  expect(JSON.parse(String(sent.body))).toEqual({ email: 'member@example.test', password: 'The-right-password-1' })
  // The page holds no credential: the cookie the API set is all that signs its requests.
  expect(api.calls.mock.calls.every(([, init]) => !('Authorization' in ((init as RequestInit).headers as Record<string, string>)))).toBe(true)

  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
  expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Your activity' })).toBeNull()
  expect(api.calls).toHaveBeenCalledWith('/api/auth/sign-out', expect.objectContaining({ method: 'POST', body: '{}' }))
})

it('says how long to wait when sign-in attempts are limited', async () => {
  api.limited = true
  render(<Dashboard />)
  await signIn('The-right-password-1')
  expect((await screen.findByRole('alert')).textContent).toBe('Too many attempts. Try again in 5 minutes.')
  expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy()
})

it('offers the form again when a request learns that the session has ended', async () => {
  // The page still believes in a session that the API has ended, and its own check is slow to answer.
  setSession({ user: { id: 'user-1', email: 'member@example.test' } })
  let release!: (response: Response) => void
  api.session = new Promise(resolve => { release = resolve })
  render(<Dashboard />)
  expect(screen.getByRole('heading', { name: 'Your activity' })).toBeTruthy()
  expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Your activity' })).toBeNull()
  expect(api.calls).toHaveBeenCalledWith('/api/usage', expect.anything())
  release(Response.json(null))
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy())
})

it('shows the totals to someone who is not signed in', async () => {
  render(<Dashboard />)
  const totals = within(await screen.findByRole('region', { name: 'Totals' }))
  expect(totals.getByText('Members').parentElement!.textContent).toBe('Members3')
  expect(totals.getByText('Hours used').parentElement!.textContent).toBe('Hours used2all time')
  expect(screen.getByRole('img', { name: 'Active people per day, last 30 days' })).toBeTruthy()
  expect(api.calls.mock.calls.map(([url]) => url)).not.toContain('/api/usage')
})

it('stops asking for everyone’s activity once the API says this account is no admin', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  api.signedIn = true
  render(<Dashboard />)
  expect(await screen.findByText(/only visible to Pebble admins/)).toBeTruthy()
  const asked = () => api.calls.mock.calls.filter(([url]) => String(url).startsWith('/api/usage/admin')).length
  expect(asked()).toBe(1)
  await vi.advanceTimersByTimeAsync(61_000)
  expect(asked()).toBe(1)
  // Its own numbers and the totals keep refreshing.
  expect(api.calls.mock.calls.filter(([url]) => url === '/api/usage').length).toBe(3)
})

it('shows an admin everyone, read a page at a time, with their photos', async () => {
  URL.createObjectURL = vi.fn(() => 'blob:photo')
  URL.revokeObjectURL = vi.fn()
  const seen = person(1, { displayName: 'Ada', username: 'ada', lastSeenAt: new Date(Date.now() - 3 * 3_600_000).toISOString(), minutesUsed: 125, daysActive: 4, messagesSent: 7, messagesReceived: 9, profileOpens: 11 })
  const online = person(2, { displayName: 'Grace', username: 'grace', online: true, lastSeenAt: new Date().toISOString(), hasPhoto: true })
  const never = person(3, { displayName: 'Linus', username: 'linus' })
  api.signedIn = true
  api.pages = new Map([
    ['/api/usage/admin/users?limit=100', Response.json({ items: [seen, never], nextCursor: 'the next page' })],
    ['/api/usage/admin/users?limit=100&cursor=the+next+page', Response.json({ items: [online], nextCursor: null })],
    [`/api/usage/admin/users/${online.id}/photo`, new Response(new Blob(['jpeg']), { headers: { 'Content-Type': 'image/jpeg' } })],
  ])
  const page = render(<Dashboard />)
  const people = within(await screen.findByRole('region', { name: 'Users' }))
  expect(people.getByText('3 of 3 users · 1 online')).toBeTruthy()
  // Grace's photo replaces her initial once it has loaded; the others keep theirs.
  await waitFor(() => expect(page.container.querySelector('.dash-avatar img')?.getAttribute('src')).toBe('blob:photo'))
  // Most recently seen first; whoever was never seen comes last.
  expect(people.getAllByRole('row').slice(1).map(row => row.textContent)).toEqual([
    'Grace@graceOnline now0m0000',
    'A' + 'Ada@ada3h ago2h 5m47911',
    'L' + 'Linus@linusNever0m0000',
  ])
  expect(page.container.querySelectorAll('.dash-avatar img')).toHaveLength(1)
  expect(api.calls.mock.calls.filter(([url]) => String(url).includes('/photo')).map(([url]) => url)).toEqual([`/api/usage/admin/users/${online.id}/photo`])

  fireEvent.change(people.getByRole('searchbox', { name: 'Search users' }), { target: { value: 'LIN' } })
  expect(people.getByText('1 of 3 users · 1 online')).toBeTruthy()
  fireEvent.click(people.getByRole('button', { name: 'Time used' }))
  fireEvent.change(people.getByRole('searchbox', { name: 'Search users' }), { target: { value: '' } })
  expect(people.getAllByRole('row').slice(1).map(row => within(row).getByRole('cell', { name: /@/ }).textContent)).toEqual(['AAda@ada', 'GGrace@grace', 'LLinus@linus'])
})
