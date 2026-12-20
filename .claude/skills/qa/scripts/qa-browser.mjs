// Browser helper for QA agents. Drives the running local app with Playwright as a QA user.
//
// Command line (quick look at one page):
//   node qa-browser.mjs look <user|guest> <path> [WIDTHxHEIGHT] [screenshot.png]
//   e.g. node qa-browser.mjs look alice /messages 390x844 qa/runs/<run>/screenshots/msg-inbox.png
//   Prints the page's accessibility tree (what a screen reader sees), alerts, and any
//   console errors, page errors, failed requests and 5xx responses.
//
// Library (multi-step checks): write a small .mjs script in your run's scratch folder:
//   import { openAs, createUser, latestEmailLinks } from '/abs/path/.claude/skills/qa/scripts/qa-browser.mjs'
//   const { page, problems, shot, close } = await openAs('alice', { width: 390, height: 844 })
//   await page.goto('/messages'); ...; await shot('qa/runs/<run>/screenshots/x.png'); console.log(problems); await close()
//
// The database has no seed. `createUser('alice')` registers alice@example.com with password
// "password123" (or QA_PASSWORD), confirms the address through Mailpit and finishes onboarding;
// it does nothing for a user who already exists. `openAs` signs in through the API, which allows
// 30 password sign-ins per 5 minutes per address, so reuse a page rather than signing in per step.
//
// Playwright: `playwright-core` is not a dependency of the repo. Install it once under the ignored
// qa/ folder: `mkdir -p qa/.tools && echo '{"private":true}' > qa/.tools/package.json &&
// pnpm add --dir qa/.tools --ignore-workspace playwright-core`. Chromium is PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
// or `chromium` on PATH.
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const project = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const { chromium } = createRequire(join(project, 'qa/.tools/package.json'))('playwright-core')
// The signed-in app (the mobile entry), with the API under /api.
export const BASE = process.env.QA_BASE_URL ?? 'http://127.0.0.1:3002'
const MAIL = process.env.QA_MAIL_URL ?? 'http://127.0.0.1:8025'
const PASSWORD = process.env.QA_PASSWORD ?? 'password123'
const emailOf = user => user.includes('@') ? user : `${user}@example.com`

function chromiumPath() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  try { return execFileSync('which', ['chromium'], { encoding: 'utf8' }).trim() } catch { return undefined }
}

async function api(path, init = {}) {
  const response = await fetch(`${BASE}${path}`, { ...init, headers: { 'Content-Type': 'application/json', Origin: BASE, ...init.headers } })
  return { response, body: await response.json().catch(() => null) }
}

// Registers, confirms and onboards a QA user unless they can already sign in.
export async function createUser(user, { displayName = user[0].toUpperCase() + user.slice(1), birthdate = '2000-01-15' } = {}) {
  const email = emailOf(user)
  const signIn = await api('/api/auth/sign-in/email', { method: 'POST', body: JSON.stringify({ email, password: PASSWORD }) })
  if (signIn.response.ok) return
  const since = new Date()
  const signUp = await api('/api/auth/sign-up/email', { method: 'POST', body: JSON.stringify({ email, password: PASSWORD, name: '' }) })
  if (!signUp.response.ok) throw new Error(`Could not register ${email}: ${JSON.stringify(signUp.body)}`)
  let link
  for (let tries = 0; !link && tries < 20; tries++) {
    link = (await latestEmailLinks(email, since)).find(href => href.includes('/auth/confirm'))
    if (!link) await new Promise(done => setTimeout(done, 500))
  }
  if (!link) throw new Error(`No confirmation mail for ${email} in Mailpit`)
  const token = new URL(link).searchParams.get('token')
  const confirm = await fetch(`${BASE}/api/auth/verify-email?${new URLSearchParams({ token })}`, { headers: { Origin: BASE } })
  const cookie = confirm.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  const username = user.replace(/[^a-z0-9._]/gi, '_').slice(0, 30)
  const onboarding = await api('/api/account/onboarding', { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify({ username, displayName, birthdate }) })
  if (!onboarding.response.ok) throw new Error(`Could not onboard ${email}: ${JSON.stringify(onboarding.body)}`)
}

// user: a QA name ("alice"), a full email, or "guest" for signed out.
export async function openAs(user, viewport = { width: 1280, height: 860 }) {
  const browser = await chromium.launch({ executablePath: chromiumPath() })
  const context = await browser.newContext({ viewport, baseURL: BASE })
  if (user !== 'guest') {
    // The session cookie lands in the browser context, as when the user signs in on the page.
    const response = await context.request.post('/api/auth/sign-in/email', { data: { email: emailOf(user), password: PASSWORD }, headers: { Origin: BASE } })
    if (!response.ok()) throw new Error(`Could not sign in ${emailOf(user)}: ${await response.text()}`)
  }
  const page = await context.newPage()
  const problems = []
  page.on('console', message => { if (message.type() === 'error') problems.push(`console: ${message.text().slice(0, 300)}`) })
  page.on('pageerror', error => problems.push(`page error: ${String(error).slice(0, 300)}`))
  page.on('requestfailed', request => problems.push(`request failed: ${request.method()} ${request.url()} (${request.failure()?.errorText})`))
  // 4xx can be expected (401 when signed out); the URL lets you judge.
  page.on('response', response => { if (response.status() >= 400) problems.push(`${response.status()}: ${response.request().method()} ${response.url()}`) })
  page.on('dialog', dialog => { problems.push(`dialog: ${dialog.message()}`); void dialog.dismiss() })
  const shot = async path => { mkdirSync(dirname(resolve(path)), { recursive: true }); await page.screenshot({ path, fullPage: true }); return path }
  return { browser, context, page, problems, shot, close: () => browser.close() }
}

// Links in the newest local email to `to` (Mailpit), for registration and password reset flows.
export async function latestEmailLinks(to, since = new Date(Date.now() - 60_000)) {
  const list = await (await fetch(`${MAIL}/api/v1/messages`)).json()
  const message = list.messages.find(item => item.To?.some(address => address.Address === to) && new Date(item.Created) >= since)
  if (!message) return []
  const full = await (await fetch(`${MAIL}/api/v1/message/${message.ID}`)).json()
  return [...full.HTML.matchAll(/href="([^"]+)"/g)].map(match => match[1].replaceAll('&amp;', '&'))
}

if (process.argv[2] === 'look') {
  const [, , , user = 'guest', path = '/', size = '1280x860', screenshot] = process.argv
  const [width, height] = size.split('x').map(Number)
  const { page, problems, shot, close } = await openAs(user, { width, height })
  try {
    await page.goto(path)
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {})
    // The messaging socket keeps the page from going fully idle; give data loads a moment.
    await page.waitForTimeout(1500)
    console.log(`URL: ${page.url()}  (${width}x${height}, ${user})`)
    console.log(`Horizontal overflow: ${await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)}`)
    console.log('--- Page (accessibility tree) ---')
    const tree = await page.locator('body').ariaSnapshot()
    console.log(tree.length > 12_000 ? `${tree.slice(0, 12_000)}\n… (truncated)` : tree)
    if (screenshot) console.log(`Screenshot: ${await shot(screenshot)}`)
    console.log('--- Problems ---')
    console.log(problems.length ? problems.join('\n') : 'none')
  } finally { await close() }
}
