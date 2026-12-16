import { expect, test, type Page } from '@playwright/test'
import { eventId, wiringFixture } from './wiring-fixture'

const day = (offset: number, hour: number) => new Date(Date.UTC(2026, 10, 1 + offset, hour)).toISOString()
const fixtureEvents = [
  { id: eventId, title: 'Campus coffee walk', category: 'Social', starts_at: day(0, 18), location_name: 'Library' },
  { id: 'e0000000-0000-4000-8000-000000000002', title: 'Intramural soccer final', category: 'Competition/Tournament', starts_at: day(1, 20), location_name: 'Athletic Fields' },
  { id: 'e0000000-0000-4000-8000-000000000003', title: 'Resume workshop', category: 'Workshop', starts_at: day(2, 15), location_name: null },
  { id: 'e0000000-0000-4000-8000-000000000004', title: 'A cappella showcase with a very long title that has to wrap neatly', category: 'Performance/Showcase', starts_at: day(5, 23), location_name: 'Staller Center for the Arts, Recital Hall' },
].map(event => ({ description: 'Details.', ends_at: null, address: null, city: null, image_url: null, source: 'sbengaged', source_url: 'https://example.test/e', status: 'active', distance_miles: null, ...event }))

async function fixture(page: Page) {
  await page.clock.setFixedTime(new Date('2026-11-01T12:00:00Z'))
  await wiringFixture(page)
  await page.route('**/api/events?*', route => route.fulfill({ json: { events: fixtureEvents, categories: [], page: 1, hasMore: false } }))
}

for (const width of [320, 390, 630, 1280]) {
  test(`event directory lays out by day at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await fixture(page)
    await page.goto('/events')
    await expect(page.getByRole('heading', { name: 'Events', exact: true })).toBeVisible()
    const row = page.locator('a.ev-row').first()
    await expect(row).toBeVisible()
    await expect(row).toHaveCSS('background-color', 'rgb(255, 255, 255)')
    await expect(page.getByRole('region', { name: /^Today/ })).toBeVisible()
    await expect(page.getByText(/looking for company|event & people/i)).toHaveCount(0)
    const columns = await page.locator('.ev-list').first().evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)
    expect(columns).toBe(width >= 900 ? 2 : 1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    // Rows stay compact enough to scan several per screen.
    expect((await row.boundingBox())!.height).toBeLessThanOrEqual(110)
    for (const chip of await page.locator('.ev-chip').all()) {
      const box = (await chip.boundingBox())!
      expect(box.height).toBeGreaterThanOrEqual(40)
    }
    await page.screenshot({ path: test.info().outputPath(`events-${width}.png`) })
  })
}

test('chips and search filter instantly and live in the URL', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await fixture(page)
  const reads: URL[] = []
  page.on('request', request => { if (request.url().includes('/api/events?')) reads.push(new URL(request.url())) })
  await page.goto('/events')
  await expect(page.locator('a.ev-row')).toHaveCount(4)
  await page.getByRole('group', { name: 'Type' }).getByRole('button', { name: 'Sports' }).click()
  await expect(page.locator('a.ev-row')).toHaveCount(1)
  await expect(page.getByRole('button', { name: 'Sports' })).toHaveAttribute('aria-pressed', 'true')
  expect(new URL(page.url()).searchParams.get('type')).toBe('sports')
  await page.getByRole('button', { name: 'Sports' }).click()
  await page.getByRole('group', { name: 'When' }).getByRole('button', { name: 'Today' }).click()
  await expect(page.locator('a.ev-row')).toHaveCount(1)
  await expect(page.getByRole('heading', { name: 'Campus coffee walk' })).toBeVisible()
  await page.getByRole('button', { name: 'Any time' }).click()
  await page.getByRole('searchbox', { name: 'Search events' }).fill('staller')
  await expect(page.locator('a.ev-row')).toHaveCount(1)
  expect(new URL(page.url()).searchParams.get('q')).toBe('staller')
  await page.getByRole('button', { name: 'Clear search' }).click()
  await expect(page.locator('a.ev-row')).toHaveCount(4)
  // Filtering never re-reads the directory.
  expect(reads.every(url => url.searchParams.get('limit') === '50' && !url.searchParams.has('category'))).toBe(true)
})

test('event detail is a full-bleed screen with facts and a way back', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await fixture(page)
  await page.goto('/events?type=social')
  await page.locator('a.ev-row').first().click()
  await expect(page.getByRole('heading', { name: 'Campus coffee walk', level: 1 })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeHidden()
  const hero = (await page.locator('.ev-hero').boundingBox())!
  expect(hero.x).toBe(0)
  expect(hero.width).toBe(390)
  await expect(page.getByText('Library', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: test.info().outputPath('event-detail.png'), fullPage: true })
  await page.getByRole('link', { name: 'All events' }).click()
  await expect(page).toHaveURL(/\/events\?type=social$/)
  await expect(page.getByRole('button', { name: 'Social' })).toHaveAttribute('aria-pressed', 'true')
})
