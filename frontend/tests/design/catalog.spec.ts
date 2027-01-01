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
  await expect(page.locator('main')).toHaveScreenshot('actions.png')
  await story(page, 'components-controls--profile')
  await expect(page.locator('main')).toHaveScreenshot('profile.png')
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
  await expect(page.locator('main')).toHaveScreenshot('colors.png')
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
  await expect(page.locator('main')).toHaveScreenshot('graphite.png')
})
