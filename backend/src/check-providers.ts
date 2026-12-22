// Operator-only diagnostics. No public endpoint, real email or push message.
import nodemailer from 'nodemailer'
import { loadEnv } from './env.js'
import { fcmSender, readServiceAccount } from './push/fcm.js'

const env = loadEnv()
async function check(name: string, configured: boolean, probe: () => Promise<void>) {
  if (!configured) {
    console.log(name, 'disabled')
    return
  }
  try {
    await probe()
    console.log(name, 'ok')
  } catch {
    console.error(name, 'failed')
    process.exitCode = 1
  }
}

await Promise.all([
  check('SMTP connection', !!env.SMTP_URL, async () => {
    await nodemailer.createTransport(env.SMTP_URL!).verify()
  }),
  check('Firebase token', !!env.FCM_SERVICE_ACCOUNT_JSON, async () => {
    await fcmSender(readServiceAccount(env.FCM_SERVICE_ACCOUNT_JSON!)).verify()
  }),
  check('Google discovery', !!env.GOOGLE_CLIENT_ID, async () => {
    const response = await fetch('https://accounts.google.com/.well-known/openid-configuration', { signal: AbortSignal.timeout(10000) })
    if (!response.ok || (await response.json() as { issuer?: string }).issuer !== 'https://accounts.google.com') throw new Error()
  }),
])
