import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

async function review(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready)
  const { violations } = await new AxeBuilder({ page }).analyze()
  if (violations.length) await test.info().attach(name, { body: JSON.stringify(violations), contentType: 'application/json' })
  expect.soft(violations.map(v => [v.id, v.nodes.map(node => [node.target, node.failureSummary])])).toEqual([])
  expect.soft(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await expect.soft(page).toHaveScreenshot(name + '.png')
}

test('public directory and keyboard filter', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.route('**/api/**', route => route.fulfill({ json: { items: [], nextCursor: null, categories: [] } }))
  await page.goto('http://127.0.0.1:6320/explore')
  await expect(page.getByText('No events here yet.')).toBeVisible()
  const button = page.getByRole('button', { name: 'Filter events' })
  await button.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(button).toBeFocused()
  await review(page, 'web')
})

test('mobile sign-in at 320px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 760 })
  await page.route('**/api/**', route => route.fulfill({ body: route.request().url().endsWith('providers') ? '{"google":false}' : 'null', contentType: 'application/json' }))
  await page.goto('http://127.0.0.1:6322/login')
  await page.getByLabel('Password', { exact: true }).focus()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Show password' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: 'Hide password' })).toBeFocused()
  await review(page, 'mobile')
})

for (const device of ['iPhone', 'Samsung']) {
  test('offline HTML prototype on ' + device, async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 960 })
    const external: string[] = []
    await page.route(/^https?:/, route => {
      external.push(route.request().url())
      return route.abort()
    })
    await page.goto(new URL('../../../prototypes/pebble.html', import.meta.url).href)
    await page.getByRole('button', { name: device }).click()
    const events = page.locator('aside').getByRole('button', { name: 'Events' })
    await events.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('button', { name: 'Filter events' })).toBeVisible()
    await review(page, device)
    expect(external).toEqual([])
  })
}
