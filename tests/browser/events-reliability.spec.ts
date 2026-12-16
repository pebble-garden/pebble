import { expect, test, type Page } from '@playwright/test'
import { eventId, wiringFixture } from './wiring-fixture'

test.use({ viewport: { width: 390, height: 844 } })

const base = { description: null, ends_at: null, location_name: 'Campus', address: null, city: null, image_url: null, source: 'Campus', source_url: null, status: 'active', distance_miles: null }
const events = [
  { ...base, id: eventId, title: 'Health fair', category: 'Health Clinic/Screening', starts_at: '2099-11-04T17:00:00Z' },
  { ...base, id: 'e0000000-0000-4000-8000-000000000002', title: 'Jazz night', category: 'Performance/Showcase', starts_at: '2099-11-05T23:00:00Z' },
]

async function fixture(page: Page, publicView = false) {
  if (publicView) await page.route('**/src/mobile/main.tsx*', route => route.fulfill({ contentType: 'application/javascript', body: 'import "/src/main.tsx"' }))
  const state = await wiringFixture(page, { guest: publicView })
  const requests: URL[] = []
  let failure = ''
  await page.route('**/api/events?*', async route => {
    const url = new URL(route.request().url())
    requests.push(url)
    if (failure === 'network') return route.abort('failed')
    if (failure) return route.fulfill({ status: 503, json: { error: 'Events are unavailable. Try again.' } })
    return route.fulfill({ json: { events, categories: [], page: Number(url.searchParams.get('page')), hasMore: false } })
  })
  return { ...state, requests, fail: (value: string) => { failure = value } }
}

for (const publicView of [false, true]) {
  test(`${publicView ? 'public explore' : 'private events'} keeps filters through detail, Close and history`, async ({ page }) => {
    const state = await fixture(page, publicView)
    const root = publicView ? '/explore' : '/events'
    await page.goto(root)
    await expect(page.locator('a.ev-row')).toHaveCount(2)
    await page.getByRole('button', { name: 'Wellness' }).click()
    await page.getByRole('button', { name: 'Next 7 days' }).click()
    await expect(page.locator('a.ev-row')).toHaveCount(0)
    await page.getByRole('button', { name: 'Any time' }).click()
    await expect(page.locator('a.ev-row')).toHaveCount(1)
    const search = new URL(page.url()).search
    expect(search).toBe('?type=wellness')
    await page.locator('a.ev-row').click()
    await page.getByRole('link', { name: 'All events', exact: true }).waitFor()
    expect(new URL(page.url()).search).toBe(search)
    await page.goBack()
    await expect(page.getByRole('button', { name: 'Wellness' })).toHaveAttribute('aria-pressed', 'true')
    await page.goForward()
    await page.getByRole('link', { name: 'All events', exact: true }).click()
    expect(new URL(page.url()).search).toBe(search)
    await expect(page.locator('a.ev-row')).toHaveCount(1)
    // Each chip press is a history entry; Back undoes the last filter.
    await page.getByRole('button', { name: 'Arts & shows' }).click()
    await expect(page.getByRole('heading', { name: 'Jazz night' })).toBeVisible()
    await page.goBack()
    await expect(page.getByRole('heading', { name: 'Health fair' })).toBeVisible()
    expect(state.calls.filter(call => ['POST', 'PUT', 'DELETE'].includes(call.method))).toHaveLength(0)
  })
}

test('older category links open as the matching type', async ({ page }) => {
  await fixture(page)
  await page.goto(`/events?category=${encodeURIComponent('Health Clinic/Screening')}&page=3`)
  await expect(page.getByRole('button', { name: 'Wellness' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('a.ev-row')).toHaveCount(1)
  // The next filter change drops the retired parameters.
  await page.getByRole('button', { name: 'All types' }).click()
  expect(new URL(page.url()).search).toBe('')
})

test('reads every page of the directory up to the cap', async ({ page }) => {
  await wiringFixture(page)
  const pages: string[] = []
  await page.route('**/api/events?*', route => {
    const url = new URL(route.request().url())
    const number = Number(url.searchParams.get('page'))
    pages.push(String(number))
    return route.fulfill({ json: { events: [{ ...base, id: `e0000000-0000-4000-8000-00000000000${number}`, title: `Page ${number}`, category: 'Social', starts_at: `2099-11-0${number}T17:00:00Z` }], categories: [], page: number, hasMore: true } })
  })
  await page.goto('/events')
  await expect(page.locator('a.ev-row')).toHaveCount(4)
  expect(pages).toEqual(['1', '2', '3', '4'])
  await expect(page.getByText('Showing the first 4 events.', { exact: false })).toBeVisible()
})

for (const failure of ['http', 'network']) {
  test(`recovers from a ${failure} failure with an explicit reload`, async ({ page }) => {
    const state = await fixture(page)
    state.fail(failure)
    await page.goto('/events')
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(page.locator('a.ev-row')).toHaveCount(0)
    state.fail('')
    await page.getByRole('button', { name: 'Reload saved data', exact: true }).click()
    await expect(page.locator('a.ev-row')).toHaveCount(2)
  })
}

test('direct links ignore unknown filter values', async ({ page }) => {
  await fixture(page)
  await page.goto('/events?when=someday&type=nonsense&q=')
  await expect(page.getByRole('button', { name: 'Any time' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: 'All types' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('a.ev-row')).toHaveCount(2)
})
