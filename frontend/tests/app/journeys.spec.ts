import { expect, test } from '@playwright/test'

const web = 'http://127.0.0.1:6310'
const mobile = 'http://127.0.0.1:6312'

test('guest recovers a failed read and filters the real directory', async ({ page }) => {
  await page.route('**/api/events?*', route => route.fulfill({ status: 503 }))
  await page.goto(web + '/explore')
  const retry = page.getByRole('button', { name: 'Reload saved data' })
  await expect(retry).toBeVisible()
  await page.unroute('**/api/events?*')
  await retry.click()
  await expect(page.getByText('Food club')).toBeVisible()
  await page.getByRole('button', { name: 'Filter events' }).click()
  await page.getByLabel('Category').selectOption('Music')
  await expect(page.getByText('Food club')).toHaveCount(0)
  await page.getByRole('link', { name: /Music club/ }).click()
  await expect(page).toHaveURL(/explore\/[a-f0-9-]+/)
  await expect(page.getByText('Meet in the fictional courtyard.')).toBeVisible()
})

test('private routes, saved profile, conversation and logout', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 840 })
  await page.goto(mobile + '/profile')
  await expect(page).toHaveURL(/\/login\?returnTo=/)
  await page.getByLabel('Email', { exact: true }).fill('ada@example.test')
  await page.getByLabel('Password', { exact: true }).fill('pebble-dev-password')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  const edit = page.getByRole('button', { name: 'Edit profile' })
  await edit.click()
  await page.getByLabel('Display name').fill('Ada Spring')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Profile saved')).toBeVisible()
  await page.goto(mobile + '/profile')
  await expect(page.getByText('Ada Spring').first()).toBeVisible()
  await page.goto(mobile + '/messages')
  await page.getByRole('link', { name: /Ben/ }).click()
  await page.getByPlaceholder('Message…').fill('Fictional study break')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(page.getByRole('log').getByText('Fictional study break')).toBeVisible()
  await page.reload()
  await expect(page.getByRole('log').getByText('Fictional study break')).toHaveCount(1)
  await page.goto(mobile + '/logout')
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page).toHaveURL(/\/login$/)
  await page.goto(mobile + '/messages')
  await expect(page).toHaveURL(/\/login\?returnTo=/)
})

test('account deletion requires confirmation and revokes a second session', async ({ page, browser }) => {
  const other = await browser.newContext()
  try {
    for (const session of [page, await other.newPage()]) {
      await session.goto(mobile + '/profile?section=account')
      await session.getByLabel('Email', { exact: true }).fill('gus@example.test')
      await session.getByLabel('Password', { exact: true }).fill('pebble-dev-password')
      await session.getByRole('button', { name: 'Sign in', exact: true }).click()
      await expect(session.getByRole('button', { name: /^Delete account/ })).toBeVisible()
    }
    const open = page.getByRole('button', { name: /^Delete account/ })
    await open.click()
    const confirm = page.getByLabel('Type DELETE to confirm')
    const remove = page.getByRole('button', { name: 'Delete my account' })
    await confirm.fill('delete')
    await expect(remove).toBeDisabled()
    await page.getByRole('button', { name: 'Keep my account' }).click()
    await open.click()
    await expect(confirm).toHaveValue('')
    expect((await other.request.get(mobile + '/api/account')).status()).toBe(200)
    await confirm.fill('DELETE')
    const deleted = page.waitForResponse(response =>
      response.url() === mobile + '/api/account' && response.request().method() === 'DELETE')
    await remove.click()
    expect((await deleted).status()).toBe(204)
    await expect(page).toHaveURL(/\/login/)
    expect((await other.request.get(mobile + '/api/account')).status()).toBe(401)
    const second = other.pages()[0]
    await second.goto(mobile + '/profile')
    await expect(second).toHaveURL(/\/login\?returnTo=/)
  } finally {
    await other.close()
  }
})
