// What the rehearsal does with the app, through one machine's nginx, as a client would. Runs
// inside that machine's `api` container, which has Node and reaches `web` and the mail catcher:
//
//   node --input-type=module - <command> [arguments] < app.mjs
//
//   signup <email>             sign up, follow the mailed link; prints the user's id
//   signin <email>             prints a bearer token
//   block <token> <userId>     the signed-in user blocks someone
//   blocks <token>             prints the ids the signed-in user has blocked, one per line
//   listen <token> <seconds>   prints `changed` when the realtime socket delivers a change
//   ready                      exits 0 when /api/ready answers 200
//
// Exits 1 with the reason when anything answers otherwise than expected.

/* global process, console, fetch, setTimeout, clearTimeout, WebSocket -- Node's */

// Also the app's origin (APP_URL in the rehearsal), which the requests carry as a browser's do.
const WEB = 'http://web:8081'
const PASSWORD = 'rehearsal-password-1'
const [command, ...args] = process.argv.slice(2)

function fail(message) {
  console.error(message)
  process.exit(1)
}

async function call(method, path, { token, body } = {}) {
  const headers = { Origin: WEB }
  if (token) headers.Authorization = `Bearer ${token}`
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetch(`${WEB}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await response.text()
  if (!response.ok) fail(`${method} ${path} answered ${response.status}: ${text}`)
  return { response, json: text ? JSON.parse(text) : null }
}

/** The token in the newest mail to `email`, from the mail catcher's API. */
async function mailedToken(email) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const search = await fetch(`${process.env.MAIL_API}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`).then(r => r.json())
    const id = search.messages?.[0]?.ID
    if (id) {
      const message = await fetch(`${process.env.MAIL_API}/api/v1/message/${id}`).then(r => r.json())
      const match = /[?&]token=([A-Za-z0-9._-]+)/.exec(message.Text ?? '')
      if (match) return match[1]
    }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  return fail(`no mail with a link reached ${email}`)
}

async function signIn(email) {
  const { response } = await call('POST', '/api/auth/sign-in/email', { body: { email, password: PASSWORD } })
  return response.headers.get('set-auth-token') ?? fail('signing in gave no token')
}

switch (command) {
  case 'signup': {
    const [email] = args
    await call('POST', '/api/auth/sign-up/email', { body: { name: '', email, password: PASSWORD } })
    await call('GET', `/api/auth/verify-email?token=${await mailedToken(email)}`)
    const { json } = await call('GET', '/api/auth/get-session', { token: await signIn(email) })
    console.log(json.user.id)
    break
  }
  case 'signin':
    console.log(await signIn(args[0]))
    break
  case 'block':
    await call('PUT', `/api/blocks/${args[1]}`, { token: args[0] })
    break
  case 'blocks': {
    const { json } = await call('GET', '/api/blocks?limit=100', { token: args[0] })
    for (const item of json.items) console.log(item.userId)
    break
  }
  case 'listen': {
    const [token, seconds] = args
    const socket = new WebSocket(`${WEB.replace('http', 'ws')}/api/realtime`)
    const timer = setTimeout(() => fail(`no change arrived within ${seconds}s`), Number(seconds) * 1000)
    socket.addEventListener('open', () => socket.send(JSON.stringify({ type: 'auth', token })))
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(String(data))
      // Printed once authenticated, so the caller knows when to make the change.
      if (message.type === 'ready') console.log('ready')
      if (message.type === 'error') fail(`the socket refused: ${message.code}`)
      if (message.type === 'event' && message.event === 'changed') {
        clearTimeout(timer)
        console.log('changed')
        socket.close()
      }
    })
    socket.addEventListener('error', () => fail('the socket failed'))
    break
  }
  case 'ready': {
    const response = await fetch(`${WEB}/api/ready`)
    if (response.status !== 200) fail(`/api/ready answered ${response.status}`)
    break
  }
  default:
    fail(`unknown command ${command}`)
}
