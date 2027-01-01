import AxeBuilder from '@axe-core/playwright'
import { editor } from '../fixtures/editor'
import { expect, test, type Page } from '@playwright/test'

async function story(page: Page, id: string) {
  await page.goto(`/iframe.html?id=${id}&viewMode=story`)
  await expect(page.locator('main.catalog')).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

test('every catalog example fits a compact screen', async ({ page, request }) => {
  const index = await (await request.get('/index.json')).json()
  const ids = Object.keys(index.entries)
  expect(ids.length).toBeGreaterThan(0)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  for (const id of ids) {
    await story(page, id)
    expect(await page.evaluate(() => document.documentElement.scrollWidth), id).toBeLessThanOrEqual(320)
  }
  expect(errors).toEqual([])
})

test('mobile actions and inputs retain their appearance and behavior', async ({ page }) => {
  await story(page, 'components-button--states')
  await expect(page.getByRole('button', { name: 'Saving…' })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Done' })).toHaveCSS('min-height', '44px')
  await expect(page.getByRole('button', { name: 'Send request' })).toHaveCSS('min-height', '48px')
  await expect.soft(page.locator('main')).toHaveScreenshot('actions.png')
  await story(page, 'components-controls--profile')
  await expect.soft(page.locator('main')).toHaveScreenshot('profile.png')
  const chip = page.getByRole('button', { name: 'Hiking' })
  await expect(chip).toHaveAttribute('aria-pressed', 'true')
  await expect(chip).toHaveCSS('animation-name', 'none')
  await chip.click()
  await expect(chip).toHaveAttribute('aria-pressed', 'false')
  await page.getByRole('switch').click()
  await expect(page.getByRole('switch')).not.toBeChecked()
})

test('a sheet returns keyboard focus on dismissal', async ({ page }) => {
  await story(page, 'components-controls--bottom-sheet')
  const trigger = page.getByRole('button', { name: 'Filter events' })
  await trigger.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Filter events' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

test('desktop visual reference for Storybook palette roles', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  await story(page, 'foundations-pebble--colors')
  await expect(page.getByTitle('--action-primary').getByText('#990000')).toBeVisible()
  await expect.soft(page.locator('main')).toHaveScreenshot('colors.png')
})

test('the Storybook palette uses the same primary action across features', async ({ page }) => {
  await story(page, 'patterns-color-in-use--shared-actions')
  for (const [name, action] of [['Friends', 'Send request'], ['Dating', 'Connect'], ['Events', 'View event']]) {
    const category = page.getByRole('button', { name })
    await category.click()
    await page.mouse.move(0, 0)
    await expect(category).toHaveCSS('background-color', 'rgb(252, 238, 238)')
    await expect(category).toHaveCSS('color', 'rgb(153, 0, 0)')
    const primary = page.getByRole('button', { name: action })
    await expect(primary).toHaveCSS('background-color', 'rgb(153, 0, 0)')
    await expect(primary).toHaveCSS('color', 'rgb(255, 255, 255)')
    await primary.hover()
    await expect(primary).toHaveCSS('background-color', 'rgb(107, 0, 13)')
  }
})

test('active controls have at least 3:1 edge contrast and live text at least 4.5:1', async ({ page }) => {
  await story(page, 'components-controls--profile')
  const name = page.getByRole('textbox', { name: 'Display name' })
  await expect(name).toHaveCSS('border-color', 'rgb(102, 102, 108)')
  await expect(page.getByRole('textbox', { name: 'Username' })).toHaveCSS('border-color', 'rgb(198, 40, 40)')
  await page.keyboard.press('Tab')
  await expect(name).toBeFocused()
  await expect(name).toHaveCSS('outline-color', 'rgb(153, 0, 0)')
  await checkContrast(page)
})

test('graphite profile controls retain contrast', async ({ page }) => {
  await story(page, 'components-controls--profile&globals=appearance:graphite')
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(16, 16, 18)')
  await checkContrast(page)
})

async function checkContrast(page: Page) {
  const ratios = await page.evaluate(() => {
    function luminance(css: string) {
      const [red, green, blue] = (css.match(/\d+/g) ?? []).map(channel => {
        const unit = Number(channel) / 255
        return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4
      })
      return red * 0.2126 + green * 0.7152 + blue * 0.0722
    }
    function contrast(element: Element, color: string) {
      let surface = element
      while (surface.parentElement && getComputedStyle(surface).backgroundColor === 'rgba(0, 0, 0, 0)') {
        surface = surface.parentElement
      }
      const a = luminance(color)
      const b = luminance(getComputedStyle(surface).backgroundColor)
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
    }
    return Array.from(document.querySelectorAll('main :is(input:not([type=checkbox]), .chip, .field-hint, .account-error)')).map(element => {
      const style = getComputedStyle(element)
      return {
        text: contrast(element, style.color),
        edge: element.matches('input, .chip') ? contrast(element, style.borderColor) : null,
      }
    })
  })
  expect(ratios.length).toBeGreaterThan(0)
  for (const { text, edge } of ratios) {
    expect(text).toBeGreaterThanOrEqual(4.5)
    if (edge !== null) expect(edge).toBeGreaterThanOrEqual(3)
  }
}

test('the catalog uses bundled DM Sans Variable at the original sizes and weights', async ({ page }) => {
  await story(page, 'foundations-pebble--typography')
  const typography = await page.locator('main :is(h2, h3, p, small, code)').evaluateAll(elements =>
    elements.map(element => {
      const style = getComputedStyle(element)
      return [style.fontFamily.split(',')[0].replaceAll('"', ''), style.fontSize, style.fontWeight]
    }),
  )
  expect(typography).toEqual([
    ['DM Sans Variable', '12px', '400'],
    ['DM Sans Variable', '30px', '800'],
    ['DM Sans Variable', '19px', '700'],
    ['DM Sans Variable', '12px', '400'],
    ['DM Sans Variable', '15px', '400'],
    ['DM Sans Variable', '14px', '400'],
    ['DM Sans Variable', '12px', '400'],
  ])
  const loaded = await page.evaluate(() => Array.from(document.fonts).filter(face => face.status === 'loaded').map(face => face.family))
  expect(loaded).toContain('DM Sans Variable')
  expect(loaded).not.toContain('Manrope Variable')
})

test('graphite and refined proposals work together on a compact screen', async ({ page }) => {
  await story(page, 'patterns-color-in-use--shared-actions&globals=appearance:graphite;shape:refined')
  const action = page.getByRole('button', { name: 'Send request' })
  await expect(action).toHaveCSS('background-color', 'rgb(180, 20, 36)')
  await expect(action).toHaveCSS('color', 'rgb(255, 255, 255)')
  await expect(action).toHaveCSS('border-radius', '8px')
  await expect(page.getByRole('button', { name: 'Friends' })).toHaveCSS('color', 'rgb(255, 112, 122)')
  await page.getByRole('button', { name: 'Events' }).click()
  await expect.soft(page.locator('main')).toHaveScreenshot('graphite.png')
})

test('campus search and event filter drafts stay separate until applied', async ({ page }) => {
  await story(page, 'screens-mobile--events')
  await expect(page.locator('a[aria-current=page]')).toHaveAccessibleName('Events')
  await expect.soft(page.locator('main')).toHaveScreenshot('campus-events.png')
  const filters = page.getByRole('button', { name: 'Filter events' })
  await filters.click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('Event types').click()
  await dialog.getByRole('button', { name: 'Music' }).click()
  await expect(dialog.getByRole('button', { name: 'Show 2 events' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(filters).toBeFocused()
  await expect(page.getByText('Board game night')).toBeVisible()
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  const search = page.getByRole('searchbox')
  await search.fill('club')
  await filters.click()
  await dialog.getByText('Date', { exact: true }).click()
  await dialog.getByRole('button', { name: /January 5,/ }).click()
  await dialog.getByRole('button', { name: /January 10,/ }).click()
  await expect(dialog).toHaveScreenshot('campus-filter.png')
  await dialog.getByText('Event tags').click()
  await dialog.getByRole('button', { name: 'Free', exact: true }).click()
  await dialog.getByRole('button', { name: 'Beginner friendly' }).click()
  await dialog.getByRole('button', { name: 'Show 1 event' }).click()
  await expect(page.getByText('Beginner climbing night')).toBeVisible()
  await expect(page.getByText('Board game night')).toHaveCount(0)
  await page.getByRole('button', { name: 'Clear search' }).click()
  await expect(search).toBeFocused()
  await filters.click()
  await dialog.getByRole('button', { name: 'Clear', exact: true }).click()
  await dialog.getByRole('button', { name: 'Show 7 events' }).click()
  await page.getByRole('button', { name: 'Close search' }).click()
  await page.getByText('Food', { exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Open now' })).toBeVisible()
})

test('calendar supports keyboard navigation, reverse ranges and reset', async ({ page }) => {
  await story(page, 'components-selection--calendar')
  await page.getByRole('button', { name: /January 5,/ }).focus()
  await page.keyboard.press('PageDown')
  const february = page.getByRole('button', { name: /February 5,/ })
  await expect(february).toBeFocused()
  await page.keyboard.press('Enter')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Enter')
  await expect(page.locator('output')).toHaveText('2027-01-29 – 2027-02-05')
  await page.getByRole('button', { name: 'Clear dates' }).click()
  await expect(page.getByRole('button', { pressed: true })).toHaveCount(0)
})

test('confirmations start on the safe choice and dismiss back to the trigger', async ({ page }) => {
  await story(page, 'components-selection--menu-and-confirmation')
  const trigger = page.getByRole('button', { name: 'Attendance options' })
  await trigger.click()
  await page.getByRole('button', { name: 'I’m not going anymore' }).click()
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await expect(page.getByText('You’re going')).toBeVisible()
})

test('four mobile destinations, card changes and photo viewer focus', async ({ page }) => {
  await story(page, 'screens-mobile--discover')
  await expect(page.getByRole('navigation').getByRole('link')).toHaveCount(4)
  await page.getByRole('button', { name: 'Next card' }).click()
  await page.getByRole('button', { name: /Beginner climbing night/ }).click()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('group', { name: 'Card 2 of 3' })).toBeVisible()
  const photo = page.getByRole('button', { name: 'View Alex’s photo' })
  await photo.click()
  await expect(page.getByRole('dialog', { name: 'Photo' }).getByRole('img')).toHaveAttribute('alt', 'Alex')
  await page.keyboard.press('Escape')
  await expect(photo).toBeFocused()
  await page.getByRole('link', { name: 'Messages, 2 unread' }).click()
  await expect(page.getByText('Conversations')).toBeVisible()
  await page.getByRole('link', { name: 'Profile' }).click()
  await expect(page.getByRole('heading', { name: 'Maya' })).toBeVisible()
})

test('radio selection and age bounds work from the keyboard', async ({ page }) => {
  await story(page, 'components-selection--search-and-segments')
  await page.getByRole('radio', { name: 'Everyone' }).focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('radio', { name: 'Friends' })).toBeChecked()
  await expect(page.getByRole('status')).toHaveText('Alex, Maya')
  await story(page, 'components-selection--sliders-and-dropdown')
  await page.getByRole('slider', { name: 'Minimum age' }).focus()
  await page.keyboard.press('End')
  await expect(page.locator('output').first()).toHaveText('24–26')
  await page.getByRole('slider', { name: 'Maximum age' }).focus()
  await page.keyboard.press('End')
  await expect(page.locator('output').first()).toHaveText('24–40+')
})

for (const width of [320, 1024]) {
  test(`accessibility and keyboard recovery at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 800 })
    async function scan(label: string) {
      const { violations } = await new AxeBuilder({ page }).include('main.catalog').analyze()
      if (violations.length) await info.attach(label, { body: JSON.stringify(violations), contentType: 'application/json' })
      expect.soft(violations.map(v => [v.id, v.nodes.map(n => n.target)]), label).toEqual([])
    }
    for (const id of ['components-button--states', 'components-controls--profile', 'patterns-service-states--recovery']) {
      await story(page, id)
      await scan(id)
    }
    const reload = page.getByRole('button', { name: 'Reload saved data' })
    await expect(page.getByRole('alert')).toHaveText(editor.offline)
    await page.keyboard.press('Tab')
    await expect(reload).toBeFocused()
    await page.keyboard.press('Enter')
    const field = page.getByRole('textbox', { name: 'Display name' })
    const save = page.getByRole('button', { name: 'Save changes' })
    await field.fill('')
    await expect(field).toHaveAccessibleDescription(editor.invalid)
    await expect(save).toBeDisabled()
    await scan('validation')
    await field.fill(editor.draft)
    await page.keyboard.press('Tab')
    await expect(save).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(field).toHaveValue(editor.saved)
    await field.fill(editor.draft)
    await save.click()
    await expect(page.getByRole('alert')).toHaveText(editor.uncertain)
    await expect(save).toBeDisabled()
    await scan('uncertain')
    await reload.click()
    await expect(field).toHaveValue(editor.saved)
  })
}
