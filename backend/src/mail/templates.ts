import type { Mail } from './mailer.js'

const escape = (value: string) => value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)

function linkMail(to: string, subject: string, intro: string, action: string, url: string, footer: string): Mail {
  return {
    to,
    subject,
    text: `${intro}\n\n${action}: ${url}\n\n${footer}`,
    html: `<p>${escape(intro)}</p><p><a href="${escape(url)}">${escape(action)}</a></p><p style="color:#666">${escape(footer)}</p>`,
  }
}

const ignore = "If you didn't ask for this, you can ignore this email."

export const confirmEmail = (to: string, url: string) =>
  linkMail(to, 'Confirm your Pebble account', 'Welcome to Pebble! Confirm your email address to finish signing up.', 'Confirm email', url, `This link expires in 24 hours. ${ignore}`)

export const resetPassword = (to: string, url: string) =>
  linkMail(to, 'Reset your Pebble password', 'Someone asked to reset the password for this Pebble account.', 'Choose a new password', url, `This link expires in 1 hour. ${ignore}`)

export const confirmEmailChange = (to: string, url: string, newEmail: string, side: 'old' | 'new') =>
  linkMail(
    to,
    'Confirm your new Pebble email',
    side === 'old'
      ? `Someone asked to change this Pebble account's email to ${newEmail}. Both addresses must confirm the change.`
      : 'Confirm this address as the new email for your Pebble account. Your current address must confirm too.',
    'Confirm change', url, `This link expires in 24 hours. ${ignore}`,
  )

export function reauthenticationCode(to: string, code: string): Mail {
  return {
    to,
    subject: 'Your Pebble verification code',
    text: `Your verification code is ${code}. It expires in 10 minutes. ${ignore}`,
    html: `<p>Your verification code is</p><p style="font-size:24px;letter-spacing:4px"><b>${code}</b></p><p style="color:#666">It expires in 10 minutes. ${escape(ignore)}</p>`,
  }
}

export function signUpAttemptOnExistingAccount(to: string, signInUrl: string): Mail {
  return linkMail(to, 'Sign-up attempt on your Pebble account', 'Someone tried to create a Pebble account with this email, but you already have one.', 'Sign in', signInUrl, ignore)
}
