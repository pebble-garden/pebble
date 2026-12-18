// Screenshots of every screen of the signed-in app and the public web site, as the people of
// the dev seed, for comparing the look of two versions pixel by pixel (compare.mjs).
//
//   node .claude/skills/qa/scripts/screens.mjs <output dir> [name filter]
//
// The same shots come out the same only from the same data: run it against a database freshly
// restored from one seeded copy (see SKILL.md, "Visual baseline"), and against production builds
// (`vite preview`), where the development-only extras are absent. It changes the database as a
// person would (opening a chat marks it read), so restore the copy before every run.
//
// Environment: SCREENS_APP_URL (default http://127.0.0.1:3002), SCREENS_WEB_URL
// (http://127.0.0.1:3000), SCREENS_PASSWORD (the dev seed's), SCREENS_CLOCK (an ISO time the
// browser's clock stays at; unset: the real clock). Requests to other hosts never leave the
// machine: images get one fixed picture and everything else fails, so the map shows its
// unavailable state. Needs playwright-core under qa/.tools (see qa-browser.mjs).
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const project = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const tools = createRequire(join(project, 'qa/.tools/package.json'))
const { chromium } = tools('playwright-core')
const { PNG } = tools('pngjs')

const APP = process.env.SCREENS_APP_URL ?? 'http://127.0.0.1:3002'
const WEB = process.env.SCREENS_WEB_URL ?? 'http://127.0.0.1:3000'
const PASSWORD = process.env.SCREENS_PASSWORD ?? 'pebble-dev-password'
const CLOCK = process.env.SCREENS_CLOCK
// SCREENS_STYLES=1 also writes <shot>.styles.json, every element's computed style for compare.mjs,
// and <shot>.html, the page's DOM at that moment.
const STYLES = process.env.SCREENS_STYLES === '1'
const [outDir, filter] = process.argv.slice(2)
if (!outDir) throw new Error('usage: screens.mjs <output dir> [name filter]')

const PHONE = { width: 390, height: 844 }
const DESKTOP = { width: 1280, height: 860 }
const email = user => `${user}@example.test`

// One flat picture stands in for every remote image (event posters, map tiles).
const placeholder = (() => {
  const png = new PNG({ width: 64, height: 64 })
  for (let i = 0; i < png.data.length; i += 4) png.data.set([180, 196, 188, 255], i)
  return PNG.sync.write(png)
})()

const byName = (page, role, name) => page.getByRole(role, { name, exact: false }).first()
const click = (role, name) => async page => { await byName(page, role, name).click() }
const steps = (...actions) => async page => { for (const action of actions) { await action(page); await settle(page) } }
const fail = (pattern, status = 503) => ({ pattern, status })

// name, product (app | web), user (or guest), viewport, path, then optional act, failing
// requests, color scheme and full-page capture (default: only for shots without an act, since
// a full-page capture of an open dialog repeats the page around it).
const SHOTS = [
  // Signed out, phone.
  { name: 'app-login', user: 'guest', path: '/login' },
  { name: 'app-login-error', user: 'guest', path: '/login', act: async page => {
    await page.getByLabel('Email').fill('ada@example.test')
    await page.getByLabel('Password', { exact: true }).fill('not-the-password')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  } },
  { name: 'app-register', user: 'guest', path: '/register' },
  { name: 'app-forgot-password', user: 'guest', path: '/forgot-password' },
  { name: 'app-confirm-email', user: 'guest', path: '/auth/confirm?token=made-up' },
  { name: 'app-reset-password', user: 'guest', path: '/auth/reset?token=made-up' },
  { name: 'app-email-change', user: 'guest', path: '/auth/email-change?token=made-up' },
  { name: 'app-terms', user: 'guest', path: '/terms' },
  { name: 'app-privacy', user: 'guest', path: '/privacy' },
  { name: 'app-cookies', user: 'guest', path: '/cookies' },
  { name: 'app-delete-account-policy', user: 'guest', path: '/delete-account' },
  { name: 'app-child-safety', user: 'guest', path: '/child-safety' },
  { name: 'app-boot-loading', user: 'guest', path: '/login', hold: '**/api/auth/get-session*' },

  // ada: photos, Friends and Dating, a chat with ben, a request from cleo, a Garden.
  { name: 'ada-garden', user: 'ada', path: '/home' },
  { name: 'ada-garden-earn', user: 'ada', path: '/home', act: click('button', 'How to earn Pebbles') },
  { name: 'ada-garden-inventory', user: 'ada', path: '/home', act: click('button', 'Open Garden inventory') },
  { name: 'ada-garden-activity', user: 'ada', path: '/home', act: click('button', 'Open weekly Garden activity') },
  { name: 'ada-events', user: 'ada', path: '/events' },
  { name: 'ada-events-filters', user: 'ada', path: '/events', act: click('button', 'Filter events') },
  { name: 'ada-event-detail', user: 'ada', path: '/events', act: async page => { await page.locator('.event-card').first().click() }, fullPage: true },
  { name: 'ada-events-error', user: 'ada', path: '/events', fail: [fail('**/api/events?*'), fail('**/api/events')] },
  { name: 'ada-discover-dating', user: 'ada', path: '/matchmaking' },
  { name: 'ada-discover-friends', user: 'ada', path: '/matchmaking?mode=friends' },
  { name: 'ada-discover-area', user: 'ada', path: '/matchmaking', act: click('button', 'Search area & preferences') },
  { name: 'ada-discover-dating-preferences', user: 'ada', path: '/matchmaking', act: click('button', 'Dating preferences') },
  { name: 'ada-discover-friends-preferences', user: 'ada', path: '/matchmaking?mode=friends&preferences=true' },
  { name: 'ada-discover-safety', user: 'ada', path: '/matchmaking', act: click('button', 'Block or report') },
  { name: 'ada-discover-interest', user: 'ada', path: '/matchmaking', act: async page => { await page.getByRole('button', { name: /shared interest/ }).first().click() } },
  { name: 'ada-activity', user: 'ada', path: '/activity' },
  { name: 'ada-messages', user: 'ada', path: '/messages' },
  { name: 'ada-messages-error', user: 'ada', path: '/messages', fail: [fail('**/api/conversations*')] },
  { name: 'ada-requests', user: 'ada', path: '/messages/requests' },
  { name: 'ada-chat', user: 'ada', path: '/messages', act: async page => { await page.locator('a[href^="/messages/chat"]').first().click() }, fullPage: true },
  { name: 'ada-chat-options', user: 'ada', path: '/messages', act: steps(
    async page => { await page.locator('a[href^="/messages/chat"]').first().click() },
    async page => { await page.locator('summary[aria-label="Conversation options and safety"]').click() },
  ) },
  { name: 'ada-chat-members', user: 'ada', path: '/messages', act: steps(
    async page => { await page.locator('a[href^="/messages/chat"]').first().click() },
    click('button', 'View conversation members'),
  ) },
  { name: 'ada-chat-draft', user: 'ada', path: '/messages', act: steps(
    async page => { await page.locator('a[href^="/messages/chat"]').first().click() },
    async page => { await page.locator('.chat-composer textarea, .chat-composer input, textarea').first().fill('A draft that is never sent') },
  ) },
  { name: 'ada-profile', user: 'ada', path: '/profile' },
  { name: 'ada-profile-preview', user: 'ada', path: '/profile', act: click('button', 'Preview') },
  { name: 'ada-profile-edit', user: 'ada', path: '/profile', act: click('button', 'Edit profile') },
  { name: 'ada-profile-about', user: 'ada', path: '/profile', act: click('button', 'About you') },
  { name: 'ada-profile-interests', user: 'ada', path: '/profile', act: click('button', 'Interests & availability') },
  { name: 'ada-profile-dating', user: 'ada', path: '/profile', act: click('button', 'Dating details') },
  { name: 'ada-profile-photo', user: 'ada', path: '/profile', act: click('button', 'Preview photo 1') },
  { name: 'ada-settings', user: 'ada', path: '/profile?section=settings' },
  { name: 'ada-settings-discovery', user: 'ada', path: '/profile?section=discovery' },
  { name: 'ada-settings-notifications', user: 'ada', path: '/profile?section=notifications' },
  { name: 'ada-settings-account', user: 'ada', path: '/profile?section=account' },
  { name: 'ada-settings-safety', user: 'ada', path: '/profile?section=safety' },
  { name: 'ada-settings-privacy', user: 'ada', path: '/profile?section=privacy' },
  { name: 'ada-logout', user: 'ada', path: '/logout' },
  { name: 'ada-not-found', user: 'ada', path: '/no-such-page' },
  { name: 'ada-account-error', user: 'ada', path: '/profile', fail: [fail('**/api/account')] },

  // The other people: the other side of a chat, a sent request, a block, single-mode setups.
  { name: 'ben-messages', user: 'ben', path: '/messages' },
  { name: 'ben-chat', user: 'ben', path: '/messages', act: async page => { await page.locator('a[href^="/messages/chat"]').first().click() }, fullPage: true },
  { name: 'cleo-discover', user: 'cleo', path: '/matchmaking' },
  { name: 'cleo-activity', user: 'cleo', path: '/activity' },
  { name: 'dan-messages', user: 'dan', path: '/messages' },
  { name: 'eli-discover-dating-setup', user: 'eli', path: '/matchmaking?mode=dating' },
  { name: 'eli-profile', user: 'eli', path: '/profile' },
  { name: 'fay-discover', user: 'fay', path: '/matchmaking' },
  { name: 'fay-discover-friends-setup', user: 'fay', path: '/matchmaking?mode=friends' },
  { name: 'fay-friends-setup-dialog', user: 'fay', path: '/matchmaking?mode=friends', act: click('button', 'Set up Friends') },
  { name: 'fay-area-picker', user: 'fay', path: '/matchmaking?mode=friends', act: click('button', 'Search area & preferences') },
  { name: 'eli-dating-setup-dialog', user: 'eli', path: '/matchmaking?mode=dating', act: click('button', 'Set up Dating') },
  { name: 'hal-onboarding', user: 'hal', path: '/onboarding' },
  { name: 'gus-garden', user: 'gus', path: '/home' },

  // The signed-in app on a wide screen: left navigation, two-column Messages.
  { name: 'desk-ada-garden', user: 'ada', size: DESKTOP, path: '/home' },
  { name: 'desk-ada-discover', user: 'ada', size: DESKTOP, path: '/matchmaking' },
  { name: 'desk-ada-events', user: 'ada', size: DESKTOP, path: '/events' },
  { name: 'desk-ada-chat', user: 'ada', size: DESKTOP, path: '/messages', act: async page => { await page.locator('a[href^="/messages/chat"]').first().click() }, fullPage: true },
  { name: 'desk-ada-profile', user: 'ada', size: DESKTOP, path: '/profile' },
  { name: 'desk-ada-settings-account', user: 'ada', size: DESKTOP, path: '/profile?section=account' },
  { name: 'desk-ada-safety-dialog', user: 'ada', size: DESKTOP, path: '/matchmaking', act: click('button', 'Block or report') },
  { name: 'desk-login', user: 'guest', size: DESKTOP, path: '/login' },

  // The public web site.
  { name: 'web-landing', product: 'web', user: 'guest', size: DESKTOP, path: '/' },
  { name: 'web-landing-phone', product: 'web', user: 'guest', path: '/' },
  { name: 'web-explore', product: 'web', user: 'guest', size: DESKTOP, path: '/explore' },
  { name: 'web-explore-filters', product: 'web', user: 'guest', size: DESKTOP, path: '/explore', act: click('button', 'Filter events') },
  { name: 'web-explore-detail', product: 'web', user: 'guest', size: DESKTOP, path: '/explore', act: async page => { await page.locator('.event-card').first().click() }, fullPage: true },
  { name: 'web-explore-phone', product: 'web', user: 'guest', path: '/explore' },
  { name: 'web-terms', product: 'web', user: 'guest', size: DESKTOP, path: '/terms' },
  { name: 'web-privacy', product: 'web', user: 'guest', size: DESKTOP, path: '/privacy' },
  { name: 'web-cookies', product: 'web', user: 'guest', size: DESKTOP, path: '/cookies' },
  { name: 'web-delete-account', product: 'web', user: 'guest', size: DESKTOP, path: '/delete-account' },
  { name: 'web-child-safety', product: 'web', user: 'guest', size: DESKTOP, path: '/child-safety' },
  { name: 'web-dashboard-guest', product: 'web', user: 'guest', size: DESKTOP, path: '/dashboard' },
  { name: 'web-dashboard', product: 'web', user: 'ada', size: DESKTOP, path: '/dashboard' },
  { name: 'web-dashboard-dark', product: 'web', user: 'ada', size: DESKTOP, path: '/dashboard', scheme: 'dark' },
  { name: 'web-dashboard-guest-dark', product: 'web', user: 'guest', size: DESKTOP, path: '/dashboard', scheme: 'dark' },
]

async function settle(page) {
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {})
  // Lazy images below the fold never load, so the wait for images is bounded.
  await page.evaluate(async () => {
    await document.fonts.ready
    const images = [...document.images].filter(image => !image.complete).map(image => new Promise(done => { image.onload = image.onerror = done }))
    await Promise.race([Promise.all(images), new Promise(done => setTimeout(done, 3_000))])
  }).catch(() => {})
  await page.waitForTimeout(700)
}

// Runs in the page: each element (and its ::before and ::after when they render), keyed by its
// position in the tree, mapped to an index into a table of distinct computed styles.
function computedStyles() {
  const table = [], index = new Map(), elements = {}
  const intern = style => {
    const text = JSON.stringify(Object.fromEntries(Array.from(style).sort().map(name => [name, style.getPropertyValue(name)])))
    if (!index.has(text)) { index.set(text, table.length); table.push(text) }
    return index.get(text)
  }
  const key = element => {
    const parts = []
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      const siblings = node.parentElement ? [...node.parentElement.children] : [node]
      parts.unshift(`${node.localName}${node.className && typeof node.className === 'string' ? '.' + node.className.trim().split(/\s+/).join('.') : ''}:${siblings.indexOf(node)}`)
    }
    return parts.join('>')
  }
  for (const element of document.querySelectorAll('*')) {
    const at = key(element)
    elements[at] = intern(getComputedStyle(element))
    for (const pseudo of ['::before', '::after']) {
      const style = getComputedStyle(element, pseudo)
      if (style.content !== 'none' && style.content !== 'normal') elements[at + pseudo] = intern(style)
    }
  }
  return { table, elements }
}

function chromiumPath() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  return execFileSync('which', ['chromium'], { encoding: 'utf8' }).trim()
}

const browser = await chromium.launch({ executablePath: chromiumPath() })
const sessions = new Map()

// One sign-in per person and product; every shot then starts in a fresh context with its cookie.
async function storageFor(user, base) {
  const key = `${user}@${base}`
  if (user === 'guest') return undefined
  if (!sessions.has(key)) {
    const context = await browser.newContext({ baseURL: base })
    const response = await context.request.post('/api/auth/sign-in/email', { data: { email: email(user), password: PASSWORD }, headers: { Origin: base } })
    if (!response.ok()) throw new Error(`Could not sign in ${email(user)}: ${response.status()} ${await response.text()}`)
    sessions.set(key, await context.storageState())
    await context.close()
  }
  return sessions.get(key)
}

mkdirSync(outDir, { recursive: true })
const failures = []
for (const shot of SHOTS) {
  if (filter && !shot.name.includes(filter)) continue
  const base = shot.product === 'web' ? WEB : APP
  const context = await browser.newContext({
    baseURL: base,
    viewport: shot.size ?? PHONE,
    deviceScaleFactor: 1,
    locale: 'en-US',
    timezoneId: 'America/New_York',
    colorScheme: shot.scheme ?? 'light',
    storageState: await storageFor(shot.user, base),
  })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  if (CLOCK) await page.clock.setFixedTime(new Date(CLOCK))
  const local = new Set([new URL(APP).host, new URL(WEB).host])
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.protocol === 'data:' || url.protocol === 'blob:' || local.has(url.host)) return route.fallback()
    if (route.request().resourceType() === 'image') return route.fulfill({ status: 200, contentType: 'image/png', body: placeholder })
    return route.abort()
  })
  for (const { pattern, status } of shot.fail ?? []) await page.route(pattern, route => route.fulfill({ status, contentType: 'application/json', body: '{"error":"unavailable"}' }))
  if (shot.hold) await page.route(shot.hold, () => {})
  try {
    await page.goto(shot.path)
    await settle(page)
    if (shot.act) { await shot.act(page); await settle(page) }
    await page.screenshot({ path: join(outDir, `${shot.name}.png`), fullPage: shot.fullPage ?? !shot.act, animations: 'disabled', caret: 'hide' })
    if (STYLES) writeFileSync(join(outDir, `${shot.name}.styles.json`), JSON.stringify(await page.evaluate(computedStyles)))
    if (STYLES) writeFileSync(join(outDir, `${shot.name}.html`), await page.content())
    process.stdout.write(`${shot.name}\n`)
  } catch (error) {
    failures.push(`${shot.name}: ${String(error).split('\n')[0]}`)
  } finally {
    await context.close()
  }
}
await browser.close()
if (failures.length) {
  console.error(`Failed shots:\n${failures.join('\n')}`)
  process.exitCode = 1
}
