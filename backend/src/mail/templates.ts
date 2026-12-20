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

/** First step of an email change, sent to the current address. */
export const confirmEmailChange = (to: string, url: string, newEmail: string) =>
  linkMail(
    to,
    'Confirm your new Pebble email',
    `Someone asked to change this Pebble account's email to ${newEmail}. Once you confirm, we will send a link to that address to finish the change.`,
    'Confirm change', url, `This link expires in 24 hours. ${ignore}`,
  )

/** Second step of an email change, sent to the new address. */
export const confirmNewEmail = (to: string, url: string) =>
  linkMail(to, 'Confirm your new Pebble email', 'Confirm this address to make it the email for your Pebble account.', 'Confirm email', url, `This link expires in 24 hours. ${ignore}`)

export function signUpAttemptOnExistingAccount(to: string, signInUrl: string): Mail {
  return linkMail(to, 'Sign-up attempt on your Pebble account', 'Someone tried to create a Pebble account with this email, but you already have one.', 'Sign in', signInUrl, ignore)
}
